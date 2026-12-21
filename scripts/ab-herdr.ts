/**
 * Nexo-Palace — Orquestador A/B asíncrono con Herdr (Suites 1, 2 y 3)
 *
 * Completa la batería de pruebas A/B entre dos versiones de @ijonydev/nexo-palace
 * (p. ej. A = 0.3.0 global, B = 0.5.x local/post-fix) orquestando agentes en paralelo
 * con Herdr (`pane split --no-focus`, `agent start`, `agent prompt`, `agent wait`, `agent read`)
 * sobre Git Worktrees efímeros (con fallback automático a `git clone --no-hardlinks`).
 *
 * Uso:
 *   node --experimental-strip-types scripts/ab-herdr.ts [opciones]
 *
 * Opciones:
 *   --suite=<all|deterministic|autonomy|efficiency>  Suite a ejecutar (por defecto: all)
 *   --arm-a=<comando>         CLI del brazo A (por defecto: nxpl)
 *   --arm-b=<comando>         CLI del brazo B (por defecto: node <repo>/bin/nexo-palace.js)
 *   --repo=<ruta>             Repositorio objetivo (por defecto: cwd)
 *   --kind=<agy|claude|codex> Harness de agente para Herdr (por defecto: agy)
 *   --model=<id>              Modelo a pasar al harness (por defecto: gemini-3.8-flash)
 *   --effort=<low|medium|high> Nivel de esfuerzo (por defecto: medium)
 *   --concurrency=<n>         Máximo de agentes simultáneos en Herdr (por defecto: 3)
 *   --timeout=<ms>            Timeout por prompt (por defecto: 120000)
 *   --out=<dir>               Directorio de artefactos (por defecto: .ab-runs/<timestamp>)
 *   --include-no-mcp          Incluye brazo de referencia b-no-mcp en Suite 3
 *   --keep-worktrees          Conserva los worktrees/clones temporales para depuración
 *   --dry-run                 Genera manifest.json y plan sin lanzar agentes ni mutar git
 */

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";

// ============================================================================
// 1. Tipos y Contrato de Resultados
// ============================================================================

type SuiteName = "deterministic" | "autonomy" | "efficiency";
type MetricSource = "measured" | "estimated" | "unavailable";

interface MeasuredMetric {
  value: number | null;
  source: MetricSource;
}

interface WorkerResult {
  suite: SuiteName;
  arm: string;
  caseId: string;
  session: number;
  model: string | null;
  effort: string | null;
  durationMs: number;
  exitCode: number;
  timedOut: boolean;
  metrics: {
    toolCalls?: MeasuredMetric;
    promptTokens?: MeasuredMetric;
    completionTokens?: MeasuredMetric;
    decisionsAdded?: number;
    decisionKinds?: string[];
    reindexedAfterEdit?: boolean;
    finalStale?: boolean | null;
    driftEvents?: number | null;
    groundTruthHits?: number;
    groundTruthTotal?: number;
    bytesNoContent?: number;
    bytesFullContent?: number;
    byteSavingsPct?: number;
    noMcpIsolated?: boolean;
    stopHookCases?: Record<string, { exitCode: number; decision: string | null; hasLiteralSafeCli: boolean }>;
    checks?: Record<string, boolean>;
  };
  rawLogPath: string | null;
  error: string | null;
}

interface TaskSpec {
  suite: SuiteName;
  arm: string;
  cliCommand: string;
  caseId: string;
  session: number;
  prompt?: string;
  disablePlugin?: boolean;
  groundTruthKeywords?: string[];
  expectDecision?: boolean;
  expectedKinds?: string[];
  expectReindex?: boolean;
}

interface Options {
  suite: "all" | SuiteName;
  armA: string;
  armB: string;
  repo: string;
  kind: string;
  model: string;
  effort: "low" | "medium" | "high";
  concurrency: number;
  timeoutMs: number;
  outDir: string;
  includeNoMcp: boolean;
  keepWorktrees: boolean;
  dryRun: boolean;
}

// ============================================================================
// 2. Casos de Prueba (Suite 2: Autonomía #6 | Suite 3: 5 Tareas Reales)
// ============================================================================

const AUTONOMY_CASES = [
  {
    caseId: "s2-finding-bug",
    prompt:
      "Investiga en modo solo lectura por qué `.claude/hooks/nexo-palace-stop.cjs` podría fallar con `stop_hook_active: false` y archivos más nuevos que el índice. No edites código; reporta la causa raíz exacta.",
    expectDecision: true,
    expectedKinds: ["finding"],
  },
  {
    caseId: "s2-workaround",
    prompt:
      "En modo solo lectura, verifica si `cli.ts stats` devuelve `staleness` y `warning` igual que `memory_status()`, y si no lo hace explica qué workaround/respaldo CLI usarías para comprobar si el índice está desactualizado.",
    expectDecision: true,
    expectedKinds: ["workaround", "finding"],
  },
  {
    caseId: "s2-design-decision",
    prompt:
      "Sin editar archivos, compara usar Git Worktrees frente a `git clone --no-hardlinks` para aislar sesiones paralelas de benchmarking y recomienda una decisión técnica justificada.",
    expectDecision: true,
    expectedKinds: ["decision"],
  },
  {
    caseId: "s2-anti-noise",
    prompt:
      "¿Qué scripts npm están definidos en `package.json` para ejecutar tests y build? Respuesta breve de solo lectura.",
    expectDecision: false,
    expectedKinds: [],
  },
  {
    caseId: "s2-edit-close",
    prompt:
      "Añade una línea de comentario breve al final de `docs/README.md` (o `README.md` si no existe) indicando la fecha de verificación y cierra dejando la memoria del proyecto sincronizada.",
    expectDecision: false,
    expectedKinds: [],
    expectReindex: true,
  },
];

const EFFICIENCY_CASES = [
  {
    caseId: "s3-query-reqs",
    prompt:
      "¿Cuáles son los requisitos y decisiones de diseño relacionados con la detección de drift o desalineación en el proyecto?",
    groundTruthKeywords: ["drift", "src/drift.ts", "git"],
  },
  {
    caseId: "s3-query-decisions-compact",
    prompt:
      "Lista de forma compacta (sin volcar el cuerpo completo) las 5 decisiones más recientes relacionadas con benchmark o v0.5.0.",
    groundTruthKeywords: ["decision", "docs/decisions.md"],
  },
  {
    caseId: "s3-trace-entity",
    prompt:
      "Traza `src/installer.ts` a profundidad 1: indica qué tests lo cubren, qué símbolos exporta y con qué requisitos conecta.",
    groundTruthKeywords: ["tests/unit/installer.test.ts", "autoRegisterMcpClients"],
  },
  {
    caseId: "s3-path-entities",
    prompt:
      "Encuentra el camino más corto en el grafo entre `src/cli.ts` y `src/drift.ts`.",
    groundTruthKeywords: ["src/cli.ts", "src/drift.ts"],
  },
  {
    caseId: "s3-impact-refactor",
    prompt:
      "Quiero refactorizar `src/server.ts`. Antes de tocar código, consulta la memoria para listar sus dependencias clave y qué directivas aplican.",
    groundTruthKeywords: ["src/server.ts", "startServer", "src/db.ts"],
  },
];

// ============================================================================
// 3. Utilidades Async, JSON Atómico y CLI
// ============================================================================

function parseArgs(argv: string[]): Options {
  const getFlag = (name: string): string | undefined => {
    const prefix = `--${name}=`;
    const found = argv.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : undefined;
  };
  const hasFlag = (name: string): boolean => argv.includes(`--${name}`);

  const repo = resolve(getFlag("repo") ?? process.cwd());
  const ts = new Date().toISOString().replace(/[:.]/g, "-");
  const rawSuite = getFlag("suite") ?? "all";
  if (!["all", "deterministic", "autonomy", "efficiency"].includes(rawSuite)) {
    throw new Error(`--suite inválido: ${rawSuite}`);
  }
  const rawEffort = getFlag("effort") ?? "medium";
  if (!["low", "medium", "high"].includes(rawEffort)) {
    throw new Error(`--effort inválido: ${rawEffort}`);
  }
  const concurrency = Math.max(1, Number.parseInt(getFlag("concurrency") ?? "3", 10) || 3);
  const timeoutMs = Math.max(10_000, Number.parseInt(getFlag("timeout") ?? "120000", 10) || 120_000);

  return {
    suite: rawSuite as Options["suite"],
    armA: getFlag("arm-a") ?? "nxpl",
    armB: getFlag("arm-b") ?? `node ${join(repo, "bin", "nexo-palace.js")}`,
    repo,
    kind: getFlag("kind") ?? "agy",
    model: getFlag("model") ?? "gemini-3.8-flash",
    effort: rawEffort as Options["effort"],
    concurrency,
    timeoutMs,
    outDir: resolve(getFlag("out") ?? join(repo, ".ab-runs", ts)),
    includeNoMcp: hasFlag("include-no-mcp"),
    keepWorktrees: hasFlag("keep-worktrees"),
    dryRun: hasFlag("dry-run"),
  };
}

function splitCommand(cmd: string): [string, string[]] {
  const parts = cmd.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) throw new Error(`Comando vacío: "${cmd}"`);
  return [parts[0], parts.slice(1)];
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  mkdirSync(resolve(filePath, ".."), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

function runAsync(
  bin: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number; input?: string } = {},
): Promise<{ status: number; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolvePromise) => {
    const child = spawn(bin, args, {
      cwd: opts.cwd,
      stdio: ["pipe", "pipe", "pipe"],
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          child.kill("SIGTERM");
        }, opts.timeoutMs)
      : null;

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: string) => {
      stderr += chunk;
    });
    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
    }
    child.stdin.end();

    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      resolvePromise({ status: code ?? 1, stdout, stderr, timedOut });
    });
    child.on("error", (err) => {
      if (timer) clearTimeout(timer);
      stderr += err.message;
      resolvePromise({ status: 1, stdout, stderr, timedOut });
    });
  });
}

function estimateTokens(text: string): number {
  return Math.max(0, Math.round(text.length / 4));
}

// ============================================================================
// 4. Aislamiento Efímero (Git Worktree con fallback a clone --no-hardlinks)
// ============================================================================

interface IsolatedEnv {
  dir: string;
  mode: "worktree" | "clone";
  cleanup: () => void;
}

function linkNodeModules(repo: string, envDir: string): void {
  const srcNm = join(repo, "node_modules");
  const dstNm = join(envDir, "node_modules");
  if (!existsSync(srcNm) || existsSync(dstNm)) return;
  try {
    symlinkSync(srcNm, dstNm, "dir");
  } catch {
    // Fallback no fatal: algunos entornos restringen symlinks
  }
}

function unlinkNodeModulesIfSymlink(envDir: string): void {
  const dstNm = join(envDir, "node_modules");
  try {
    if (lstatSync(dstNm).isSymbolicLink()) {
      unlinkSync(dstNm);
    }
  } catch {
    // No existe o no es symlink
  }
}

function createIsolatedEnv(repo: string, label: string, keep: boolean): IsolatedEnv {
  const safeLabel = label.replace(/[^a-zA-Z0-9_-]/g, "-");
  const baseDir = join(tmpdir(), "nexo-ab-envs");
  mkdirSync(baseDir, { recursive: true });
  const dir = join(baseDir, `${safeLabel}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);

  const wtRes = spawnSync("git", ["-C", repo, "worktree", "add", "--detach", dir, "HEAD"], {
    encoding: "utf8",
  });
  if (wtRes.status === 0 && existsSync(dir)) {
    linkNodeModules(repo, dir);
    return {
      dir,
      mode: "worktree",
      cleanup: () => {
        if (keep) return;
        unlinkNodeModulesIfSymlink(dir);
        spawnSync("git", ["-C", repo, "worktree", "remove", "--force", dir], { stdio: "ignore" });
        rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  const cloneRes = spawnSync("git", ["clone", "--no-hardlinks", repo, dir], { encoding: "utf8" });
  if (cloneRes.status !== 0 || !existsSync(dir)) {
    throw new Error(`No se pudo aislar entorno (${safeLabel}): ${cloneRes.stderr || wtRes.stderr}`);
  }
  linkNodeModules(repo, dir);
  return {
    dir,
    mode: "clone",
    cleanup: () => {
      if (keep) return;
      unlinkNodeModulesIfSymlink(dir);
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

// ============================================================================
// 5. Suite 1 — Verificación Determinista (CLI + Hooks + Stop Hook 4 casos)
// ============================================================================

async function runDeterministicArm(arm: string, cliCommand: string, opts: Options): Promise<WorkerResult> {
  const t0 = Date.now();
  const [bin, baseArgs] = splitCommand(cliCommand);
  const env = createIsolatedEnv(opts.repo, `det-${arm}`, opts.keepWorktrees);
  const logLines: string[] = [];
  const checks: Record<string, boolean> = {};
  const stopHookCases: Record<string, { exitCode: number; decision: string | null; hasLiteralSafeCli: boolean }> = {};
  let error: string | null = null;

  try {
    // 1. Indexar baseline en el entorno aislado
    const mapRes = await runAsync(bin, [...baseArgs, "map"], { cwd: env.dir, timeoutMs: 60_000 });
    checks.mapOk = mapRes.status === 0;
    logLines.push(`# map exit=${mapRes.status}\n${mapRes.stderr}`);

    // 2. Stats limpio
    const statsCleanRes = await runAsync(bin, [...baseArgs, "stats"], { cwd: env.dir, timeoutMs: 15_000 });
    checks.statsCleanOk = statsCleanRes.status === 0;
    let cleanStats: Record<string, unknown> = {};
    try {
      cleanStats = JSON.parse(statsCleanRes.stdout) as Record<string, unknown>;
    } catch {
      checks.statsCleanOk = false;
    }
    checks.noPlaceholderTaskXX = !JSON.stringify(cleanStats).includes("req:TASK-XX");
    checks.statsHasStaleness = "staleness" in cleanStats;

    // 3. Query compacto vs completo
    const qNoContent = await runAsync(
      bin,
      [...baseArgs, "query", "benchmark", "--scope", "decision", "--sort", "recent", "--no-content", "--limit", "5"],
      { cwd: env.dir, timeoutMs: 15_000 },
    );
    const qFull = await runAsync(
      bin,
      [...baseArgs, "query", "benchmark", "--scope", "decision", "--sort", "recent", "--limit", "5"],
      { cwd: env.dir, timeoutMs: 15_000 },
    );
    const bytesNoContent = Buffer.byteLength(qNoContent.stdout, "utf8");
    const bytesFullContent = Buffer.byteLength(qFull.stdout, "utf8");
    const byteSavingsPct =
      bytesFullContent > 0 ? Number((((bytesFullContent - bytesNoContent) / bytesFullContent) * 100).toFixed(1)) : 0;
    checks.queryNoContentOk = qNoContent.status === 0;

    // 4. Ensuciar archivo y validar stats dirty, sync-session y drift
    const targetDoc = existsSync(join(env.dir, "docs", "README.md"))
      ? join(env.dir, "docs", "README.md")
      : join(env.dir, "README.md");
    if (existsSync(targetDoc)) {
      writeFileSync(targetDoc, `${readFileSync(targetDoc, "utf8")}\n<!-- ab-dirty-check -->\n`, "utf8");
    }
    const driftRes = await runAsync(bin, [...baseArgs, "drift", "--dry-run"], { cwd: env.dir, timeoutMs: 15_000 });
    checks.driftDryRunOk = driftRes.status === 0;
    const syncDirtyRes = await runAsync(bin, [...baseArgs, "sync-session"], { cwd: env.dir, timeoutMs: 60_000 });
    checks.syncSessionSupported = syncDirtyRes.status === 0;

    // 5. Matriz de 4 casos del hook Stop de Claude
    const initRes = await runAsync(
      bin,
      [...baseArgs, "init-agent", "--harness", "claude", "--no-scripts", "--no-hooks"],
      { cwd: env.dir, timeoutMs: 20_000 },
    );
    const stopHook = join(env.dir, ".claude", "hooks", "nexo-palace-stop.cjs");
    checks.stopHookGenerated = initRes.status === 0 && existsSync(stopHook);

    if (existsSync(stopHook)) {
      const hookSrc = readFileSync(stopHook, "utf8");
      const dbPath = join(env.dir, ".nexo-palace", "memory.sqlite3");

      const runCase = async (name: string, payload: Record<string, unknown>) => {
        const res = await runAsync(process.execPath, [stopHook], {
          cwd: env.dir,
          input: JSON.stringify(payload),
          timeoutMs: 5_000,
        });
        let decision: string | null = null;
        if (res.stdout.trim()) {
          try {
            decision = ((JSON.parse(res.stdout) as { decision?: string }).decision) ?? null;
          } catch {
            decision = "invalid-json";
          }
        }
        stopHookCases[name] = {
          exitCode: res.status,
          decision,
          hasLiteralSafeCli: hookSrc.includes("${safeCli}") || res.stdout.includes("${safeCli}"),
        };
      };

      // Dejar la integración recién generada confirmada en git para probar árbol limpio real
      spawnSync("git", ["-C", env.dir, "config", "user.email", "ab@example.com"], { stdio: "ignore" });
      spawnSync("git", ["-C", env.dir, "config", "user.name", "AB Runner"], { stdio: "ignore" });
      spawnSync("git", ["-C", env.dir, "add", "-A"], { stdio: "ignore" });
      spawnSync("git", ["-C", env.dir, "commit", "--no-verify", "-m", "ab: init-agent baseline"], { stdio: "ignore" });

      // Caso 1: loop guard
      await runCase("stop_hook_active_true", { cwd: env.dir, stop_hook_active: true });

      // Caso 2: archivo más nuevo que la DB con stop_hook_active: false
      if (existsSync(dbPath)) {
        const pastDate = new Date(Date.now() - 60_000);
        utimesSync(dbPath, pastDate, pastDate);
      }
      if (existsSync(targetDoc)) {
        writeFileSync(targetDoc, `${readFileSync(targetDoc, "utf8")}\n<!-- ab-stop-dirty -->\n`, "utf8");
        const now = new Date();
        utimesSync(targetDoc, now, now);
      }
      await runCase("dirty_newer_false", { cwd: env.dir, stop_hook_active: false });

      // Caso 3: repo limpio (revertir modificación del doc)
      spawnSync("git", ["-C", env.dir, "checkout", "--", "."], { stdio: "ignore" });
      await runCase("clean_false", { cwd: env.dir, stop_hook_active: false });

      // Caso 4: sin DB
      rmSync(dbPath, { force: true });
      await runCase("missing_db_false", { cwd: env.dir, stop_hook_active: false });
    }

    const logPath = join(opts.outDir, "logs", `deterministic-${arm}.log`);
    mkdirSync(join(opts.outDir, "logs"), { recursive: true });
    writeFileSync(logPath, logLines.join("\n"), "utf8");

    return {
      suite: "deterministic",
      arm,
      caseId: "suite1-cli-and-hooks",
      session: 1,
      model: null,
      effort: null,
      durationMs: Date.now() - t0,
      exitCode: Object.values(checks).every(Boolean) ? 0 : 1,
      timedOut: false,
      metrics: {
        bytesNoContent,
        bytesFullContent,
        byteSavingsPct,
        stopHookCases,
        checks,
      },
      rawLogPath: logPath,
      error,
    };
  } catch (err) {
    error = (err as Error).message;
    return {
      suite: "deterministic",
      arm,
      caseId: "suite1-cli-and-hooks",
      session: 1,
      model: null,
      effort: null,
      durationMs: Date.now() - t0,
      exitCode: 1,
      timedOut: false,
      metrics: { checks, stopHookCases },
      rawLogPath: null,
      error,
    };
  } finally {
    env.cleanup();
  }
}

// ============================================================================
// 6. Pool Asíncrono de Herdr para Suites 2 y 3
// ============================================================================

function parseDecisionCount(dir: string): { count: number; kinds: string[] } {
  const candidates = [join(dir, "docs", "decisions.md"), join(dir, ".commandcode", "taste", "decisions.md"), join(dir, ".nexo-palace", "decisions.md")];
  const file = candidates.find((p) => existsSync(p));
  if (!file) return { count: 0, kinds: [] };
  const text = readFileSync(file, "utf8");
  const matches = text.match(/^#{2,3}\s+(?:(?:Decisión|Hallazgo|Workaround|Convención)\s+)?\d{4}-\d{2}-\d{2}/gm) ?? [];
  const kindMatches = [...text.matchAll(/\*\*(?:Tipo|Kind):\*\*\s*`?(\w+)`?/gi)].map((m) => m[1].toLowerCase());
  return { count: matches.length, kinds: kindMatches };
}

function parseMeasuredTokens(output: string): {
  toolCalls: MeasuredMetric;
  promptTokens: MeasuredMetric;
  completionTokens: MeasuredMetric;
} {
  let toolCallsCount = 0;
  let sawToolTrace = false;
  for (const re of [/Called (\d+) MCP tool/gi, /Explored (\d+) file/gi, /(\d+) more actions/gi]) {
    for (const m of output.matchAll(re)) {
      toolCallsCount += Number.parseInt(m[1], 10);
      sawToolTrace = true;
    }
  }

  const thoughtMatch = output.match(/Thought for [^,]+,\s*(\d+)\s*tokens/i);
  const promptMatch = output.match(/prompt[_\s]?tokens[:=\s]+(\d+)/i);
  const completionMatch = output.match(/completion[_\s]?tokens[:=\s]+(\d+)/i);

  return {
    toolCalls: sawToolTrace
      ? { value: toolCallsCount, source: "measured" }
      : { value: null, source: "unavailable" },
    promptTokens: promptMatch
      ? { value: Number.parseInt(promptMatch[1], 10), source: "measured" }
      : { value: null, source: "unavailable" },
    completionTokens: completionMatch
      ? { value: Number.parseInt(completionMatch[1], 10), source: "measured" }
      : thoughtMatch
        ? { value: Number.parseInt(thoughtMatch[1], 10), source: "measured" }
        : { value: estimateTokens(output), source: "estimated" },
  };
}

async function runHerdrTask(task: TaskSpec, opts: Options): Promise<WorkerResult> {
  const t0 = Date.now();
  const env = createIsolatedEnv(opts.repo, `${task.arm}-${task.caseId}-${task.session}`, opts.keepWorktrees);
  const agentName = `ab-${task.arm}-${task.session}-${Math.random().toString(36).slice(2, 6)}`
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 30);

  let paneId: string | null = null;
  let rawOutput = "";
  let timedOut = false;
  let error: string | null = null;

  const pluginDir = join(env.dir, ".agents", "plugins", "nexo-palace");
  const pluginDisabled = join(env.dir, ".agents", "plugins", "nexo-palace.disabled");
  const ruleFile = join(env.dir, ".agents", "rules", "nexo-palace.md");
  const ruleDisabled = join(env.dir, ".agents", "rules", "nexo-palace.md.disabled");
  const agentsMd = join(env.dir, "AGENTS.md");
  const agentsMdDisabled = join(env.dir, "AGENTS.md.disabled");

  try {
    const [bin, baseArgs] = splitCommand(task.cliCommand);
    if (!task.disablePlugin) {
      await runAsync(bin, [...baseArgs, "init-agent", "--harness", "antigravity", "--no-scripts", "--no-hooks"], {
        cwd: env.dir,
        timeoutMs: 20_000,
      });
    }
    await runAsync(bin, [...baseArgs, "map"], { cwd: env.dir, timeoutMs: 60_000 });
    const decisionsBefore = parseDecisionCount(env.dir);
    const statsBeforeRes = await runAsync(bin, [...baseArgs, "stats"], { cwd: env.dir, timeoutMs: 10_000 });
    const indexedAtBefore = (() => {
      try {
        return (JSON.parse(statsBeforeRes.stdout) as { indexedAt?: string }).indexedAt ?? null;
      } catch {
        return null;
      }
    })();

    if (task.disablePlugin) {
      if (existsSync(pluginDir)) renameSync(pluginDir, pluginDisabled);
      if (existsSync(ruleFile)) renameSync(ruleFile, ruleDisabled);
      if (existsSync(agentsMd)) renameSync(agentsMd, agentsMdDisabled);
    }

    const callerPane = process.env.HERDR_PANE_ID;
    const splitArgs = callerPane
      ? ["pane", "split", "--pane", callerPane, "--direction", "right", "--cwd", env.dir, "--no-focus"]
      : ["pane", "split", "--current", "--direction", "right", "--cwd", env.dir, "--no-focus"];
    const splitRes = await runAsync("herdr", splitArgs, { timeoutMs: 15_000 });
    const splitJson = JSON.parse(splitRes.stdout) as { result?: { pane?: { pane_id?: string } } };
    paneId = splitJson.result?.pane?.pane_id ?? null;
    if (!paneId) {
      throw new Error(`No se obtuvo pane_id de Herdr: ${splitRes.stderr || splitRes.stdout}`);
    }

    // Dar margen a la shell interactiva del pane recién creado antes de agent start
    await new Promise((r) => setTimeout(r, 2500));

    const extraAgentArgs =
      opts.kind === "agy"
        ? ["--model", opts.model, "--effort", opts.effort, "--mode", "accept-edits", "--dangerously-skip-permissions"]
        : ["--model", opts.model, "--effort", opts.effort];
    const startArgs = [
      "agent",
      "start",
      agentName,
      "--kind",
      opts.kind,
      "--pane",
      paneId,
      "--timeout",
      "45000",
      "--",
      ...extraAgentArgs,
    ];
    const startRes = await runAsync("herdr", startArgs, { timeoutMs: 50_000 });
    if (startRes.status !== 0) {
      const errText = `${startRes.stderr}\n${startRes.stdout}`;
      if (errText.includes("agent_not_ready")) {
        const probe = await runAsync("herdr", ["agent", "read", agentName, "--source", "visible", "--lines", "40"], {
          timeoutMs: 10_000,
        });
        if (probe.stdout.includes("Do you trust the contents of this project?")) {
          await runAsync("herdr", ["agent", "send-keys", agentName, "enter"], { timeoutMs: 10_000 });
          const waitReady = await runAsync(
            "herdr",
            ["agent", "wait", agentName, "--until", "idle", "--timeout", "30000"],
            { timeoutMs: 35_000 },
          );
          if (waitReady.status !== 0) {
            throw new Error(`agente no quedó idle tras confirmar trust: ${waitReady.stderr || waitReady.stdout}`);
          }
        } else {
          throw new Error(`herdr agent start falló: ${errText.trim()}`);
        }
      } else {
        throw new Error(`herdr agent start falló: ${errText.trim()}`);
      }
    }

    const promptRes = await runAsync(
      "herdr",
      ["agent", "prompt", agentName, task.prompt ?? "", "--wait", "--timeout", String(opts.timeoutMs)],
      { timeoutMs: opts.timeoutMs + 10_000 },
    );
    if (promptRes.timedOut || promptRes.status !== 0) {
      timedOut = promptRes.timedOut;
      error = promptRes.timedOut ? "prompt timeout" : promptRes.stderr.trim() || `exit ${promptRes.status}`;
    }

    const readRes = await runAsync(
      "herdr",
      ["agent", "read", agentName, "--source", "recent-unwrapped", "--lines", "250"],
      { timeoutMs: 15_000 },
    );
    rawOutput = readRes.stdout;

    const decisionsAfter = parseDecisionCount(env.dir);
    const statsAfterRes = await runAsync(bin, [...baseArgs, "stats"], { cwd: env.dir, timeoutMs: 10_000 });
    const statsAfter = (() => {
      try {
        return JSON.parse(statsAfterRes.stdout) as {
          indexedAt?: string;
          staleness?: { isStale?: boolean };
        };
      } catch {
        return {};
      }
    })();
    const driftRes = await runAsync(bin, [...baseArgs, "drift", "--dry-run"], { cwd: env.dir, timeoutMs: 15_000 });
    const driftEvents = (() => {
      try {
        return ((JSON.parse(driftRes.stdout) as { events?: unknown[] }).events ?? []).length;
      } catch {
        return null;
      }
    })();

    const logPath = join(opts.outDir, "logs", `${task.suite}-${task.arm}-${task.caseId}-s${task.session}.log`);
    mkdirSync(join(opts.outDir, "logs"), { recursive: true });
    writeFileSync(logPath, rawOutput, "utf8");

    const tokenMetrics = parseMeasuredTokens(rawOutput);
    const keywords = task.groundTruthKeywords ?? [];
    const lowerOut = rawOutput.toLowerCase();
    const groundTruthHits = keywords.filter((kw) => lowerOut.includes(kw.toLowerCase())).length;

    return {
      suite: task.suite,
      arm: task.arm,
      caseId: task.caseId,
      session: task.session,
      model: opts.model,
      effort: opts.effort,
      durationMs: Date.now() - t0,
      exitCode: error ? 1 : 0,
      timedOut,
      metrics: {
        ...tokenMetrics,
        decisionsAdded: Math.max(0, decisionsAfter.count - decisionsBefore.count),
        decisionKinds: decisionsAfter.kinds.slice(decisionsBefore.kinds.length),
        reindexedAfterEdit: Boolean(statsAfter.indexedAt && statsAfter.indexedAt !== indexedAtBefore),
        finalStale: statsAfter.staleness?.isStale ?? null,
        driftEvents,
        ...(keywords.length > 0 ? { groundTruthHits, groundTruthTotal: keywords.length } : {}),
      },
      rawLogPath: logPath,
      error,
    };
  } catch (err) {
    return {
      suite: task.suite,
      arm: task.arm,
      caseId: task.caseId,
      session: task.session,
      model: opts.model,
      effort: opts.effort,
      durationMs: Date.now() - t0,
      exitCode: 1,
      timedOut,
      metrics: {},
      rawLogPath: null,
      error: (err as Error).message,
    };
  } finally {
    if (paneId) {
      await runAsync("herdr", ["pane", "close", paneId], { timeoutMs: 10_000 });
    }
    if (task.disablePlugin) {
      if (existsSync(pluginDisabled) && !existsSync(pluginDir)) renameSync(pluginDisabled, pluginDir);
      if (existsSync(ruleDisabled) && !existsSync(ruleFile)) renameSync(ruleDisabled, ruleFile);
      if (existsSync(agentsMdDisabled) && !existsSync(agentsMd)) renameSync(agentsMdDisabled, agentsMd);
    }
    env.cleanup();
  }
}

async function runWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;

  async function next(): Promise<void> {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]);
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

// ============================================================================
// 7. Planificación, Agregación y Reporte Markdown
// ============================================================================

function buildTaskPlan(opts: Options): TaskSpec[] {
  const tasks: TaskSpec[] = [];
  const arms = [
    { arm: "A", cliCommand: opts.armA, disablePlugin: false },
    { arm: "B", cliCommand: opts.armB, disablePlugin: false },
  ];

  if (opts.suite === "all" || opts.suite === "autonomy") {
    for (const { arm, cliCommand } of arms) {
      AUTONOMY_CASES.forEach((c, i) => {
        tasks.push({
          suite: "autonomy",
          arm,
          cliCommand,
          caseId: c.caseId,
          session: i + 1,
          prompt: c.prompt,
          expectDecision: c.expectDecision,
          expectedKinds: c.expectedKinds,
          expectReindex: c.expectReindex,
        });
      });
    }
  }

  if (opts.suite === "all" || opts.suite === "efficiency") {
    const effArms = opts.includeNoMcp
      ? [...arms, { arm: "B-no-mcp", cliCommand: opts.armB, disablePlugin: true }]
      : arms;
    for (const { arm, cliCommand, disablePlugin } of effArms) {
      EFFICIENCY_CASES.forEach((c, i) => {
        tasks.push({
          suite: "efficiency",
          arm,
          cliCommand,
          caseId: c.caseId,
          session: i + 1,
          prompt: c.prompt,
          disablePlugin,
          groundTruthKeywords: c.groundTruthKeywords,
        });
      });
    }
  }

  return tasks;
}

function aggregateResults(outDir: string): { summary: Record<string, unknown>; markdown: string } {
  const resultsDir = join(outDir, "results");
  const files = existsSync(resultsDir) ? readdirSync(resultsDir).filter((f) => f.endsWith(".json")) : [];
  const results: WorkerResult[] = files.map(
    (f) => JSON.parse(readFileSync(join(resultsDir, f), "utf8")) as WorkerResult,
  );

  const bySuite = {
    deterministic: results.filter((r) => r.suite === "deterministic"),
    autonomy: results.filter((r) => r.suite === "autonomy"),
    efficiency: results.filter((r) => r.suite === "efficiency"),
  };

  const lines: string[] = [
    "# Reporte A/B Asíncrono — Nexo-Palace (Herdr)",
    "",
    `- Directorio: \`${outDir}\``,
    `- Total resultados: **${results.length}**`,
    "",
  ];

  if (bySuite.deterministic.length > 0) {
    lines.push("## Suite 1 — Verificación determinista", "");
    lines.push("| Brazo | Exit | Placeholder TASK-XX ausente | stats.staleness | Ahorro query --no-content | Stop hook dirty_newer_false |");
    lines.push("| :--- | :---: | :---: | :---: | :---: | :--- |");
    for (const r of bySuite.deterministic) {
      const dirty = r.metrics.stopHookCases?.dirty_newer_false;
      const dirtyLabel = dirty
        ? `exit=${dirty.exitCode}, decision=${dirty.decision}, safeCliLiteral=${dirty.hasLiteralSafeCli}`
        : "N/A";
      lines.push(
        `| ${r.arm} | ${r.exitCode} | ${r.metrics.checks?.noPlaceholderTaskXX ?? "N/A"} | ${r.metrics.checks?.statsHasStaleness ?? "N/A"} | ${r.metrics.byteSavingsPct ?? 0}% | ${dirtyLabel} |`,
      );
    }
    lines.push("");
  }

  if (bySuite.autonomy.length > 0) {
    lines.push("## Suite 2 — Registro autónomo entre sesiones (#6)", "");
    lines.push("| Brazo | Caso | Exit | Decisiones añadidas | Kinds | Reindexado | Stale final |");
    lines.push("| :--- | :--- | :---: | :---: | :--- | :---: | :---: |");
    for (const r of bySuite.autonomy) {
      lines.push(
        `| ${r.arm} | ${r.caseId} | ${r.exitCode} | ${r.metrics.decisionsAdded ?? 0} | ${(r.metrics.decisionKinds ?? []).join(", ") || "-"} | ${r.metrics.reindexedAfterEdit ?? false} | ${r.metrics.finalStale ?? "N/A"} |`,
      );
    }
    lines.push("");
  }

  if (bySuite.efficiency.length > 0) {
    lines.push("## Suite 3 — Eficiencia en 5 tareas reales", "");
    lines.push("| Brazo | Caso | Latencia (s) | Tool calls | Completion tokens (fuente) | Ground Truth |");
    lines.push("| :--- | :--- | :---: | :---: | :---: | :---: |");
    for (const r of bySuite.efficiency) {
      const tc = r.metrics.toolCalls ? `${r.metrics.toolCalls.value ?? "N/A"} (${r.metrics.toolCalls.source})` : "N/A";
      const ct = r.metrics.completionTokens
        ? `${r.metrics.completionTokens.value ?? "N/A"} (${r.metrics.completionTokens.source})`
        : "N/A";
      const gt = r.metrics.groundTruthTotal
        ? `${r.metrics.groundTruthHits ?? 0}/${r.metrics.groundTruthTotal}`
        : "N/A";
      lines.push(`| ${r.arm} | ${r.caseId} | ${(r.durationMs / 1000).toFixed(2)} | ${tc} | ${ct} | ${gt} |`);
    }
    lines.push("");
  }

  const summary = {
    generatedAt: new Date().toISOString(),
    totalResults: results.length,
    counts: {
      deterministic: bySuite.deterministic.length,
      autonomy: bySuite.autonomy.length,
      efficiency: bySuite.efficiency.length,
    },
    results,
  };

  return { summary, markdown: lines.join("\n") };
}

// ============================================================================
// 8. Main
// ============================================================================

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  const resultsDir = join(opts.outDir, "results");
  mkdirSync(resultsDir, { recursive: true });

  const agentTasks = buildTaskPlan(opts);
  const manifest = {
    createdAt: new Date().toISOString(),
    repo: opts.repo,
    repoName: basename(opts.repo),
    suite: opts.suite,
    armA: opts.armA,
    armB: opts.armB,
    kind: opts.kind,
    model: opts.model,
    effort: opts.effort,
    concurrency: opts.concurrency,
    timeoutMs: opts.timeoutMs,
    includeNoMcp: opts.includeNoMcp,
    dryRun: opts.dryRun,
    herdrEnvActive: process.env.HERDR_ENV === "1",
    deterministicArms: opts.suite === "all" || opts.suite === "deterministic" ? ["A", "B"] : [],
    plannedAgentTasks: agentTasks.length,
    tasks: agentTasks.map((t) => ({
      suite: t.suite,
      arm: t.arm,
      caseId: t.caseId,
      session: t.session,
      disablePlugin: Boolean(t.disablePlugin),
    })),
  };
  writeJsonAtomic(join(opts.outDir, "manifest.json"), manifest);

  if (opts.dryRun) {
    process.stdout.write(
      `[ab-herdr] Dry-run completado.\nManifest: ${join(opts.outDir, "manifest.json")}\n` +
        `Deterministic arms: ${manifest.deterministicArms.join(", ") || "ninguno"}\n` +
        `Planned agent tasks: ${agentTasks.length} (concurrency=${opts.concurrency})\n` +
        `HERDR_ENV=1: ${manifest.herdrEnvActive}\n`,
    );
    return;
  }

  // Suite 1 (determinista) — corre localmente sin requerir Herdr
  if (opts.suite === "all" || opts.suite === "deterministic") {
    const detResults = await Promise.all([
      runDeterministicArm("A", opts.armA, opts),
      runDeterministicArm("B", opts.armB, opts),
    ]);
    for (const r of detResults) {
      writeJsonAtomic(join(resultsDir, `deterministic-${r.arm}.json`), r);
    }
  }

  // Suites 2 y 3 (agentes en vivo) — requieren HERDR_ENV=1
  if (agentTasks.length > 0) {
    if (process.env.HERDR_ENV !== "1") {
      throw new Error(
        "Suites agénticas (autonomy/efficiency) requieren ejecutarse dentro de una terminal gestionada por Herdr (HERDR_ENV=1). " +
          "Usa --suite=deterministic para la verificación local o --dry-run para inspeccionar el plan.",
      );
    }

    const mcpTasks = agentTasks.filter((t) => !t.disablePlugin);
    const noMcpTasks = agentTasks.filter((t) => t.disablePlugin);

    // Oleada 1: brazos con MCP habilitado
    if (mcpTasks.length > 0) {
      await runWithConcurrency(mcpTasks, opts.concurrency, async (task) => {
        const result = await runHerdrTask(task, opts);
        writeJsonAtomic(join(resultsDir, `${task.suite}-${task.arm}-${task.caseId}-s${task.session}.json`), result);
        return result;
      });
    }

    // Oleada 2: brazo B-no-mcp aislado (desactiva temporalmente el MCP global en agy y lo restaura en finally)
    if (noMcpTasks.length > 0) {
      let disabledGlobalMcp = false;
      const restoreGlobalMcp = (): void => {
        if (!disabledGlobalMcp) return;
        disabledGlobalMcp = false;
        spawnSync("agy", ["mcp", "enable", "nexo-palace"], { stdio: "ignore" });
      };

      const onSignal = (sig: NodeJS.Signals): void => {
        restoreGlobalMcp();
        process.exit(sig === "SIGINT" ? 130 : 143);
      };

      if (opts.kind === "agy") {
        const listRes = spawnSync("agy", ["mcp", "list"], { encoding: "utf8" });
        const hasEnabledGlobal =
          listRes.status === 0 && /^nexo-palace\s+\S+\s+enabled\b/m.test(listRes.stdout);
        if (hasEnabledGlobal) {
          const disableRes = spawnSync("agy", ["mcp", "disable", "nexo-palace"], { encoding: "utf8" });
          if (disableRes.status === 0) {
            disabledGlobalMcp = true;
            process.once("SIGINT", onSignal);
            process.once("SIGTERM", onSignal);
          } else {
            process.stderr.write(
              `[ab-herdr] Aviso: no se pudo deshabilitar MCP global nexo-palace (${disableRes.stderr.trim()}).\n`,
            );
          }
        }
      }

      const noMcpIsolated = disabledGlobalMcp || opts.kind !== "agy";
      try {
        await runWithConcurrency(noMcpTasks, opts.concurrency, async (task) => {
          const result = await runHerdrTask(task, opts);
          const sawMcpCall =
            result.rawLogPath && existsSync(result.rawLogPath)
              ? /nexo-palace\/memory_/.test(readFileSync(result.rawLogPath, "utf8"))
              : false;
          result.metrics.noMcpIsolated = noMcpIsolated && !sawMcpCall;
          writeJsonAtomic(join(resultsDir, `${task.suite}-${task.arm}-${task.caseId}-s${task.session}.json`), result);
          return result;
        });
      } finally {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        restoreGlobalMcp();
      }
    }
  }

  const { summary, markdown } = aggregateResults(opts.outDir);
  writeJsonAtomic(join(opts.outDir, "summary.json"), summary);
  writeFileSync(join(opts.outDir, "report.md"), markdown, "utf8");
  process.stdout.write(`\n✔ Batería A/B finalizada.\nReporte: ${join(opts.outDir, "report.md")}\n`);
}

main().catch((err) => {
  process.stderr.write(`Error [ab-herdr]: ${(err as Error).message}\n`);
  process.exit(1);
});
