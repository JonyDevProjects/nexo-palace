/**
 * Rerun Suite 3 — Eficiencia CMDCC final limpio
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, symlinkSync, lstatSync, unlinkSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const REPO = process.cwd();
const BASE = join(tmpdir(), "nexo-s3-final");
const OUT = resolve(".ab-runs/rerun-s3-cmdc");
mkdirSync(join(OUT, "results"), { recursive: true });
mkdirSync(join(OUT, "logs"), { recursive: true });

interface Env { dir: string; cleanup: () => void; bin: string; initArgs: string[]; }

function linkNM(repo: string, d: string) {
  const s = join(repo, "node_modules"), t = join(d, "node_modules");
  if (!existsSync(s) || existsSync(t)) return;
  try { symlinkSync(s, t, "dir"); } catch {}
}

function unlinkSymlink(d: string) {
  const p = join(d, "node_modules");
  try { if (lstatSync(p).isSymbolicLink()) unlinkSync(p); } catch {}
}

function mkEnv(repo: string, label: string, cliCmd: string): Env {
  const safe = label.replace(/[^a-zA-Z0-9_-]/g, "-");
  mkdirSync(BASE, { recursive: true });
  const d = join(BASE, `${safe}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);

  // Parse the CLI command
  const parts = cliCmd.trim().split(/\s+/).filter(Boolean);
  const bin = parts[0];
  const initArgs = parts.slice(1);

  const wt = spawnSync("git", ["-C", repo, "worktree", "add", "--detach", d, "HEAD"], { encoding: "utf8" });
  if (wt.status === 0 && existsSync(d)) {
    linkNM(repo, d);
    return { dir: d, bin, initArgs, cleanup: () => { unlinkSymlink(d); spawnSync("git", ["-C", repo, "worktree", "remove", "--force", d], { stdio: "ignore" }); rmSync(d, { recursive: true, force: true }); } };
  }
  throw new Error(`Failed to create env ${label}: ${(wt.stderr as Buffer)?.toString()}`);
}

// Run the CLI with binary + initArgs + caseArgs
function run(env: Env, args: string[], timeoutMs = 180000): { status: number; stdout: string; stderr: string; timedOut: boolean } {
  const fullArgs = [...env.initArgs, ...args];
  const r = spawnSync(env.bin, fullArgs, {
    cwd: env.dir,
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env },
    maxBuffer: 10 * 1024 * 1024,
    timeout: timeoutMs,
  });
  const timedOut = r.status === null;
  return {
    status: r.status ?? 1,
    stdout: Buffer.isBuffer(r.stdout) ? r.stdout.toString("utf8") : "",
    stderr: Buffer.isBuffer(r.stderr) ? r.stderr.toString("utf8") : "",
    timedOut,
  };
}

async function setupArm(name: string, env: Env): Promise<void> {
  console.log(`\n[setup ${name}] init-agent...`);
  const ir = run(env, ["init-agent", "--harness", "antigravity", "--no-scripts", "--no-hooks"], 30000);
  if (ir.status !== 0) console.warn(`[${name}] init-agent exit=${ir.status}: ${ir.stderr.slice(0, 150)}`);
  else console.log(`[setup ${name}] OK`);

  console.log(`[setup ${name}] map...`);
  const mr = run(env, ["map"], 120000);
  if (mr.status !== 0) {
    console.error(`[setup ${name}] map FAILED: ${mr.stderr.slice(0, 300)}`);
    throw new Error(`map failed for ${name}`);
  }
  console.log(`[setup ${name}] OK (${mr.stdout.length} chars)`);
}

interface Case { caseId: string; gt: string[]; args: string[]; }

const CASES: Case[] = [
  { caseId: "s3-query-reqs", gt: ["drift", "src/drift.ts", "git"], args: ["query", "drift desalineación requisito", "--scope", "requirement", "--sort", "recent", "--limit", "5"] },
  { caseId: "s3-query-decisions-compact", gt: ["decision", "docs/decisions.md"], args: ["query", "benchmark v0.5.0 decision", "--scope", "decision", "--sort", "recent", "--limit", "5"] },
  { caseId: "s3-trace-entity", gt: ["tests/unit/installer.test.ts", "autoRegisterMcpClients"], args: ["trace", "src/installer.ts", "--depth", "1"] },
  { caseId: "s3-path-entities", gt: ["src/cli.ts", "src/drift.ts"], args: ["path", "src/cli.ts", "src/drift.ts"] },
  { caseId: "s3-impact-refactor", gt: ["src/server.ts", "startServer", "src/db.ts"], args: ["trace", "src/server.ts", "--depth", "1"] },
];

interface Res { suite: "efficiency"; arm: string; caseId: string; session: number; durationMs: number; exitCode: number; timedOut: boolean; stdoutLen: number; groundTruthHits: number; groundTruthTotal: number; error: string | null; rawOutput: string; }

async function go(cs: Case, arm: string, env: Env, sess: number): Promise<Res> {
  const t0 = Date.now();
  const r = run(env, cs.args, 180000);
  const ms = Date.now() - t0;
  const hits = cs.gt.filter(kw => r.stdout.toLowerCase().includes(kw.toLowerCase())).length;
  writeFileSync(join(OUT, "logs", `cmdc-${arm}-${cs.caseId}-s${sess}.log`), `[${ms}ms] ${r.status}\n${r.stdout}`, "utf8");
  console.log(`[${arm}/${cs.caseId}] ${ms}ms exit=${r.status} gt=${hits}/${cs.gt.length}`);
  return { suite: "efficiency", arm, caseId: cs.caseId, session: sess, durationMs: ms, exitCode: r.status, timedOut: r.timedOut, stdoutLen: Buffer.byteLength(r.stdout, "utf8"), groundTruthHits: hits, groundTruthTotal: cs.gt.length, error: r.status !== 0 ? `exit ${r.status}` : null, rawOutput: r.stdout };
}

function coldProf(label: string, env: Env): { ms: number; found: boolean }[] {
  console.log(`[cold ${label}]...`);
  const rs: { ms: number; found: boolean }[] = [];
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    const r = run(env, ["path", "src/cli.ts", "src/drift.ts"], 30000);
    const ms = Date.now() - t;
    let f = false; try { f = JSON.parse(r.stdout).found === true; } catch {}
    rs.push({ ms, found: f });
    console.log(`  c${i+1}: ${ms}ms ${f?"√":"×"}`);
  }
  return rs;
}

async function main() {
  const results: Res[] = [];
  const cliA = "nxpl";
  const cliB = `node ${join(REPO, "bin", "nexo-palace.js")}`;

  console.log("\n=== Arm A ===");
  const eA = mkEnv(REPO, "s3-a", cliA);
  await setupArm("A", eA);

  console.log("\n=== Arm B ===");
  const eB = mkEnv(REPO, "s3-b", cliB);
  await setupArm("B", eB);

  console.log("\n=== Cold Start path ===");
  const ca = coldProf("A", eA);
  const cb = coldProf("B", eB);

  console.log("\n=== Cases A ===");
  for (let i = 0; i < CASES.length; i++) {
    const r = await go(CASES[i], "A", eA, i+1);
    results.push(r);
    writeFileSync(join(OUT, "results", `cmdc-A-${CASES[i].caseId}-s${i+1}.json`), JSON.stringify(r, null, 2));
  }

  console.log("\n=== Cases B ===");
  for (let i = 0; i < CASES.length; i++) {
    const r = await go(CASES[i], "B", eB, i+1);
    results.push(r);
    writeFileSync(join(OUT, "results", `cmdc-B-${CASES[i].caseId}-s${i+1}.json`), JSON.stringify(r, null, 2));
  }

  eA.cleanup();
  eB.cleanup();

  const summary = { generatedAt: new Date().toISOString(), totalResults: results.length, arms: { A: cliA, B: cliB }, coldStart: { A: ca.map(c=>({ms:c.ms,found:c.found})), B: cb.map(c=>({ms:c.ms,found:c.found})) }, results };
  writeFileSync(join(OUT, "summary.json"), JSON.stringify(summary, null, 2));

  console.log("\n═══════════════════════════════════════════════════");
  console.log(" COMPARATIVA SUITE 3 — FINAL");
  console.log("═══════════════════════════════════════════════════\n");

  for (const cs of CASES) {
    const ar = results.find(r => r.arm==="A" && r.caseId===cs.caseId)!;
    const br = results.find(r => r.arm==="B" && r.caseId===cs.caseId)!;
    const aS = ar.timedOut?"TO":ar.exitCode===0?"OK":`E${ar.exitCode}`;
    const bS = br.timedOut?"TO":br.exitCode===0?"OK":`E${br.exitCode}`;
    const gA = `${ar.groundTruthHits}/${ar.groundTruthTotal}`;
    const gB = `${br.groundTruthHits}/${br.groundTruthTotal}`;
    const df = ar.durationMs > 0 ? ((br.durationMs/ar.durationMs-1)*100).toFixed(0) : "—";
    console.log(`${cs.caseId.padEnd(25)} | A:${String(ar.durationMs).padStart(5)}ms ${aS} GT:${gA.padEnd(6)} | B:${String(br.durationMs).padStart(5)}ms ${bS} GT:${gB} | Δ${df}%`);
  }

  console.log("\nCold start path:");
  console.log("A:", ca.map(c=>`${c.ms}ms ${c.found?'√':'×'}`).join(" "));
  console.log("B:", cb.map(c=>`${c.ms}ms ${c.found?'√':'×'}`).join(" "));
  console.log(`\n✔ Done: ${join(OUT,"summary.json")}`);
}

main().catch(e => { process.stderr.write(`Error: ${e.message}\n`); process.exit(1); });
