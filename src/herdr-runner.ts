/**
 * Nexo-Palace — Runner reutilizable para agentes Herdr en entornos aislados.
 *
 * Encapsula el protocolo probado en `scripts/ab-herdr.ts`:
 *   - Detección de Herdr (`herdr status`)
 *   - Aislamiento en `git worktree` temporal (fallback a `git clone --no-hardlinks`)
 *   - Ejecución: `pane split --no-focus` -> `agent start` -> `agent prompt --wait` -> `agent read` -> `pane close`
 *   - Parseo de métricas de tokens / tool calls desde el output del agente
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export type MetricSource = "measured" | "estimated" | "unavailable";

export interface MeasuredMetric {
  value: number | null;
  source: MetricSource;
}

export interface HerdrAgentMetrics {
  toolCalls: MeasuredMetric;
  promptTokens: MeasuredMetric;
  completionTokens: MeasuredMetric;
}

export interface IsolatedEnv {
  dir: string;
  mode: "worktree" | "clone";
  cleanup(): void;
}

export interface HerdrRunOptions {
  cwd: string;
  kind: string;
  model?: string;
  effort?: "low" | "medium" | "high";
  prompt: string;
  timeoutMs?: number;
  label?: string;
}

export interface HerdrRunResult {
  paneId: string | null;
  agentName: string;
  durationMs: number;
  exitCode: number;
  timedOut: boolean;
  output: string;
  metrics: HerdrAgentMetrics;
  error: string | null;
}

interface ExecResult {
  status: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

function runAsync(
  cmd: string,
  args: string[],
  opts: { cwd?: string; timeoutMs?: number } = {},
): Promise<ExecResult> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      child.kill("SIGTERM");
    }, timeoutMs);

    child.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status: 1, stdout, stderr: err.message, timedOut: false });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status: code ?? 1, stdout, stderr, timedOut });
    });
  });
}

/** Comprueba si el binario `herdr` está disponible y su daemon responde. */
export function isHerdrAvailable(timeoutMs = 5_000): boolean {
  const res = spawnSync("herdr", ["status"], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: timeoutMs,
  });
  return res.status === 0;
}

/** Estimación aproximada de tokens a partir de longitud en caracteres (~4 chars/token). */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.round(trimmed.length / 4));
}

/** Extrae tool calls y tokens reportados (o estimados) desde la salida de un agente Herdr. */
export function parseMeasuredTokens(output: string): HerdrAgentMetrics {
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

function unlinkIfSymlink(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) unlinkSync(path);
  } catch {
    /* ignore */
  }
}

/** Crea un entorno temporal aislado (`git worktree` o fallback `git clone --no-hardlinks`). */
export function createIsolatedEnv(repoRoot: string, label: string, keep = false): IsolatedEnv {
  const absRepo = resolve(repoRoot);
  const safeLabel = label.toLowerCase().replace(/[^a-z0-9_-]/g, "-").slice(0, 40);
  const dir = join(tmpdir(), `nxpl-herdr-${safeLabel}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  mkdirSync(tmpdir(), { recursive: true });

  const wtRes = spawnSync("git", ["worktree", "add", "--detach", dir, "HEAD"], {
    cwd: absRepo,
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });

  if (wtRes.status === 0 && existsSync(dir)) {
    return {
      dir,
      mode: "worktree",
      cleanup(): void {
        if (keep) return;
        unlinkIfSymlink(join(dir, "node_modules"));
        spawnSync("git", ["worktree", "remove", "--force", dir], {
          cwd: absRepo,
          stdio: ["ignore", "pipe", "pipe"],
        });
        if (existsSync(dir)) rmSync(dir, { recursive: true, force: true });
      },
    };
  }

  const cloneRes = spawnSync("git", ["clone", "--no-hardlinks", "--depth", "1", absRepo, dir], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
  });
  if (cloneRes.status !== 0) {
    throw new Error(`No se pudo crear entorno aislado para Herdr: ${cloneRes.stderr || wtRes.stderr}`);
  }

  return {
    dir,
    mode: "clone",
    cleanup(): void {
      if (keep) return;
      unlinkIfSymlink(join(dir, "node_modules"));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

/** Ejecuta un prompt en un agente Herdr dentro de un panel aislado y limpia el panel al terminar. */
export async function runHerdrPrompt(opts: HerdrRunOptions): Promise<HerdrRunResult> {
  const t0 = Date.now();
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const suffix = Math.random().toString(36).slice(2, 6);
  const safePrefix = (opts.label ?? "bench").toLowerCase().replace(/[^a-z0-9_-]/g, "").slice(0, 18);
  const agentName = `nxpl-${safePrefix}-${suffix}`.slice(0, 30);

  let paneId: string | null = null;
  let output = "";
  let timedOut = false;
  let error: string | null = null;
  let exitCode = 0;

  try {
    const callerPane = process.env.HERDR_PANE_ID;
    const splitArgs = callerPane
      ? ["pane", "split", "--pane", callerPane, "--direction", "right", "--cwd", opts.cwd, "--no-focus"]
      : ["pane", "split", "--current", "--direction", "right", "--cwd", opts.cwd, "--no-focus"];
    const splitRes = await runAsync("herdr", splitArgs, { timeoutMs: 15_000 });
    const splitJson = JSON.parse(splitRes.stdout) as { result?: { pane?: { pane_id?: string } } };
    paneId = splitJson.result?.pane?.pane_id ?? null;
    if (!paneId) {
      throw new Error(`No se obtuvo pane_id de Herdr: ${splitRes.stderr || splitRes.stdout}`);
    }

    // Margen para que arranque la shell interactiva del panel nuevo
    await new Promise((r) => setTimeout(r, 2500));

    const extraAgentArgs: string[] = [];
    if (opts.model) extraAgentArgs.push("--model", opts.model);
    if (opts.effort) extraAgentArgs.push("--effort", opts.effort);
    if (opts.kind === "agy") {
      extraAgentArgs.push("--mode", "accept-edits", "--dangerously-skip-permissions");
    }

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
      ...(extraAgentArgs.length > 0 ? ["--", ...extraAgentArgs] : []),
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
      ["agent", "prompt", agentName, opts.prompt, "--wait", "--timeout", String(timeoutMs)],
      { timeoutMs: timeoutMs + 10_000 },
    );
    if (promptRes.timedOut || promptRes.status !== 0) {
      timedOut = promptRes.timedOut;
      exitCode = promptRes.status;
      error = promptRes.timedOut ? "prompt timeout" : promptRes.stderr.trim() || `exit ${promptRes.status}`;
    }

    const readRes = await runAsync(
      "herdr",
      ["agent", "read", agentName, "--source", "recent-unwrapped", "--lines", "250"],
      { timeoutMs: 15_000 },
    );
    output = readRes.stdout;
  } catch (err) {
    exitCode = 1;
    error = (err as Error).message;
  } finally {
    if (paneId) {
      await runAsync("herdr", ["pane", "close", paneId], { timeoutMs: 10_000 });
    }
  }

  return {
    paneId,
    agentName,
    durationMs: Date.now() - t0,
    exitCode,
    timedOut,
    output,
    metrics: parseMeasuredTokens(output),
    error,
  };
}
