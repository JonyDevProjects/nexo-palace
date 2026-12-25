import { describe, it, expect, afterEach } from "vitest";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import {
  buildCommandCodeRoutingTasteMd,
  detectCommandCodeTasteConflicts,
  detectHarnesses,
  ensureGitAttributes,
  ensurePackageScripts,
  initAgentIntegration,
  installGitHooks,
  resolveExternalPalaceCommand,
  resolvePalaceCommand,
  upsertManagedBlock,
} from "../../src/agent-integration.ts";

describe("agent-integration", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "nexo-palace-agent-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("upsertManagedBlock inserta y actualiza bloques preservando el resto del archivo", () => {
    const initial = "# Reglas del equipo\n\n- Usa TypeScript estricto.\n";
    const first = upsertManagedBlock(initial, "nexo-palace", "## Bloque 1", "html");
    expect(first).toContain("# Reglas del equipo");
    expect(first).toContain("<!-- nexo-palace:start -->");
    expect(first).toContain("## Bloque 1");

    const withFooter = `${first}\n## Notas finales\n\nNo borrar.\n`;
    const updated = upsertManagedBlock(withFooter, "nexo-palace", "## Bloque 2", "html");
    expect(updated).toContain("# Reglas del equipo");
    expect(updated).toContain("## Bloque 2");
    expect(updated).not.toContain("## Bloque 1");
    expect(updated).toContain("## Notas finales");
  });

  it("upsertManagedBlock soporta marcadores hash para scripts de shell", () => {
    const existing = "#!/bin/sh\necho 'custom hook'\n";
    const updated = upsertManagedBlock(existing, "nexo-palace", "nxpl map --best-effort", "hash");
    expect(updated).toContain("echo 'custom hook'");
    expect(updated).toContain("# --- nexo-palace:start ---");
    expect(updated).toContain("nxpl map --best-effort");

    const replaced = upsertManagedBlock(updated, "nexo-palace", "nxpl drift --dry-run", "hash");
    expect(replaced).toContain("echo 'custom hook'");
    expect(replaced).toContain("nxpl drift --dry-run");
    expect(replaced).not.toContain("nxpl map --best-effort");
  });

  it("detectHarnesses identifica carpetas de configuración en el workspace", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".cursor"), { recursive: true });
    mkdirSync(join(dir, ".github"), { recursive: true });
    writeFileSync(join(dir, "CLAUDE.md"), "# Claude\n", "utf8");

    const harnesses = detectHarnesses(dir);
    expect(harnesses).toContain("cursor");
    expect(harnesses).toContain("claude");
    expect(harnesses).toContain("copilot");
  });

  it("initAgentIntegration genera reglas multi-harness, plugin Antigravity sin NEXO_PALACE_ROOT y hook ejecutable", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "nexo-menu", scripts: { test: "vitest" } }, null, 2),
      "utf8",
    );

    const report = initAgentIntegration(dir, {
      harnesses: ["antigravity", "cursor", "claude", "copilot"],
    });

    expect(report.projectName).toBe("nexo-menu");
    expect(existsSync(join(dir, ".agents", "rules", "nexo-palace.md"))).toBe(true);
    expect(existsSync(join(dir, ".cursor", "rules", "nexo-palace.mdc"))).toBe(true);
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(true);
    expect(existsSync(join(dir, ".github", "copilot-instructions.md"))).toBe(true);

    // Plugin Antigravity sin NEXO_PALACE_ROOT fijo
    const mcpPath = join(dir, ".agents", "plugins", "nexo-palace", "mcp_config.json");
    const mcpCfg = JSON.parse(readFileSync(mcpPath, "utf8")) as {
      mcpServers: { "nexo-palace": { command: string; args: string[]; env?: unknown } };
    };
    expect(mcpCfg.mcpServers["nexo-palace"].command).toBe("npx");
    expect(mcpCfg.mcpServers["nexo-palace"].args).toEqual(["-y", "@ijonydev/nexo-palace", "serve"]);
    expect(mcpCfg.mcpServers["nexo-palace"].env).toBeUndefined();

    // Regla de Cursor tiene alwaysApply: true y matriz de decisión por intención
    const cursorMdc = readFileSync(join(dir, ".cursor", "rules", "nexo-palace.mdc"), "utf8");
    expect(cursorMdc).toContain("alwaysApply: true");
    expect(cursorMdc).toContain("memory_query");
    expect(cursorMdc).toContain("memory_map");
    expect(cursorMdc).toContain("memory_status");
    expect(cursorMdc).toContain("depth: 1");

    // Hook SessionStart de Antigravity produce salida válida por stdout (con DB y sin DB)
    const pluginDir = join(dir, ".agents", "plugins", "nexo-palace");
    const hookScript = join(pluginDir, "hooks", "session-start.cjs");
    expect(existsSync(hookScript)).toBe(true);
    const res = spawnSync(process.execPath, [hookScript], {
      cwd: pluginDir,
      input: JSON.stringify({ workspacePaths: [dir], cwd: dir }),
      encoding: "utf8",
    });
    expect(res.status).toBe(0);
    const hookOut = JSON.parse(res.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>;
    };
    expect(hookOut.injectSteps[0].systemMessage.systemMessage).toContain("memory_map");

    mkdirSync(join(dir, ".nexo-palace"), { recursive: true });
    writeFileSync(join(dir, ".nexo-palace", "memory.sqlite3"), "", "utf8");
    const resWithDb = spawnSync(process.execPath, [hookScript], {
      cwd: pluginDir,
      input: JSON.stringify({ workspacePaths: [dir], cwd: dir }),
      encoding: "utf8",
    });
    expect(resWithDb.status).toBe(0);
    const hookOutWithDb = JSON.parse(resWithDb.stdout) as {
      injectSteps: Array<{ systemMessage: { systemMessage: string } }>;
    };
    expect(hookOutWithDb.injectSteps[0].systemMessage.systemMessage).toContain("stats");
    expect(hookOutWithDb.injectSteps[0].systemMessage.systemMessage).toContain("drift --dry-run");
    expect(hookOutWithDb.injectSteps[0].systemMessage.systemMessage).toContain("trace");
    expect(hookOutWithDb.injectSteps[0].systemMessage.systemMessage).toContain("--depth 1");
    expect(hookOutWithDb.injectSteps[0].systemMessage.systemMessage).toContain("Cierre autónomo");

    // Claude Code Stop hook se genera y respeta stop_hook_active para evitar bucles
    const stopHook = join(dir, ".claude", "hooks", "nexo-palace-stop.cjs");
    const claudeSettings = join(dir, ".claude", "settings.json");
    expect(existsSync(stopHook)).toBe(true);
    expect(existsSync(claudeSettings)).toBe(true);
    const settingsJson = JSON.parse(readFileSync(claudeSettings, "utf8")) as {
      hooks: { Stop: Array<{ hooks: Array<{ command: string }> }> };
    };
    expect(
      settingsJson.hooks.Stop.some((s) =>
        s.hooks.some((h) => h.command.includes("nexo-palace-stop.cjs")),
      ),
    ).toBe(true);
    const stopActiveRes = spawnSync(process.execPath, [stopHook], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, stop_hook_active: true }),
      encoding: "utf8",
    });
    expect(stopActiveRes.status).toBe(0);
    expect(stopActiveRes.stdout).toBe("");

    // Idempotencia: segunda ejecución no produce cambios
    const second = initAgentIntegration(dir, {
      harnesses: ["antigravity", "cursor", "claude", "copilot"],
    });
    expect(second.changes.every((c) => c.action === "unchanged")).toBe(true);
  });

  it("ensurePackageScripts usa nxpl cuando está instalado y preserva scripts previos", () => {
    const dir = makeTempDir();
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify(
        {
          name: "consumer-app",
          devDependencies: { "@ijonydev/nexo-palace": "^0.1.3" },
          scripts: { "palace:map": "custom-map" },
        },
        null,
        2,
      ),
      "utf8",
    );

    expect(resolvePalaceCommand(dir)).toBe("nxpl");
    const entry = ensurePackageScripts(dir);
    expect(entry.action).toBe("updated");

    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts["palace:map"]).toBe("custom-map");
    expect(pkg.scripts["palace:drift"]).toBe("nxpl drift --dry-run");
    expect(pkg.scripts["palace:stats"]).toBe("nxpl stats");
  });

  it("installGitHooks respeta .husky si existe, usa map --best-effort y preserva hooks existentes", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".husky"), { recursive: true });
    writeFileSync(join(dir, ".husky", "post-commit"), "#!/bin/sh\necho 'done'\n", "utf8");
    chmodSync(join(dir, ".husky", "post-commit"), 0o755);

    const results = installGitHooks(dir, { strict: true });
    expect(results.map((r) => r.path)).toEqual([
      ".husky/post-commit",
      ".husky/post-merge",
      ".husky/pre-push",
    ]);

    const postCommit = readFileSync(join(dir, ".husky", "post-commit"), "utf8");
    expect(postCommit).toContain("echo 'done'");
    expect(postCommit).toContain("map --best-effort");
    expect(postCommit).not.toContain("--provider offline");

    const postMerge = readFileSync(join(dir, ".husky", "post-merge"), "utf8");
    expect(postMerge).toContain("map --best-effort");
    expect(postMerge).toContain("docs/episodes.jsonl");
    expect(postMerge).toContain("import");

    const prePush = readFileSync(join(dir, ".husky", "pre-push"), "utf8");
    expect(prePush).toContain("drift --strict");
    expect((statSync(join(dir, ".husky", "pre-push")).mode & 0o111) !== 0).toBe(true);
  });

  it("ensureGitAttributes añade merge=union para docs/episodes.jsonl de forma idempotente", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".git"), { recursive: true });
    writeFileSync(join(dir, ".gitattributes"), "*.png binary\n", "utf8");

    const first = ensureGitAttributes(dir);
    expect(first.action).toBe("updated");
    const content = readFileSync(join(dir, ".gitattributes"), "utf8");
    expect(content).toContain("*.png binary");
    expect(content).toContain("docs/episodes.jsonl merge=union");

    const second = ensureGitAttributes(dir);
    expect(second.action).toBe("unchanged");
  });

  it("installGitHooks añade guardarraíl pre-commit en repositorios Gitflow", () => {
    const dir = makeTempDir();
    spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: dir, encoding: "utf8" });
    writeFileSync(join(dir, "README.md"), "# demo\n", "utf8");
    spawnSync("git", ["add", "README.md"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["commit", "-m", "init"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["branch", "develop"], { cwd: dir, encoding: "utf8" });

    const results = installGitHooks(dir, { strict: true });
    expect(results.some((r) => r.path === ".git/hooks/pre-commit")).toBe(true);

    const preCommit = readFileSync(join(dir, ".git", "hooks", "pre-commit"), "utf8");
    expect(preCommit).toContain("Guardarraíl Gitflow");
    expect(preCommit).toContain("main|develop");
    expect(preCommit).toContain("exit 1");
  });

  it("dryRun simula cambios sin escribir archivos en disco", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "dry-repo" }), "utf8");

    const report = initAgentIntegration(dir, {
      harnesses: ["cursor", "claude"],
      dryRun: true,
    });

    expect(report.changes.some((c) => c.action === "created")).toBe(true);
    expect(existsSync(join(dir, ".cursor", "rules", "nexo-palace.mdc"))).toBe(false);
    expect(existsSync(join(dir, "CLAUDE.md"))).toBe(false);
    expect(existsSync(join(dir, ".git", "hooks", "post-commit"))).toBe(false);
  });

  it("initAgentIntegration configura invocación local con node en el propio repositorio @ijonydev/nexo-palace", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "@ijonydev/nexo-palace", scripts: {} }, null, 2),
      "utf8",
    );
    writeFileSync(join(dir, "bin", "nexo-palace.js"), "#!/usr/bin/env node\n", "utf8");
    writeFileSync(join(dir, "src", "cli.ts"), "// cli\n", "utf8");

    const report = initAgentIntegration(dir, {
      harnesses: ["antigravity", "cursor"],
      gitHooks: false,
    });

    expect(report.palaceCommand).toBe("node bin/nexo-palace.js");

    const mcpPath = join(dir, ".agents", "plugins", "nexo-palace", "mcp_config.json");
    const mcpCfg = JSON.parse(readFileSync(mcpPath, "utf8")) as {
      mcpServers: { "nexo-palace": { command: string; args: string[] } };
    };
    expect(mcpCfg.mcpServers["nexo-palace"].command).toBe("node");
    expect(mcpCfg.mcpServers["nexo-palace"].args).toEqual([
      "--experimental-strip-types",
      "--no-warnings",
      join(resolve(dir), "src", "cli.ts"),
      "serve",
    ]);

    const pkgVersion = (JSON.parse(readFileSync(join(process.cwd(), "package.json"), "utf8")) as {
      version: string;
    }).version;
    const pluginManifest = JSON.parse(
      readFileSync(join(dir, ".agents", "plugins", "nexo-palace", "plugin.json"), "utf8"),
    ) as { version: string };
    expect(pluginManifest.version).toBe(pkgVersion);

    const ruleMd = readFileSync(join(dir, ".agents", "rules", "nexo-palace.md"), "utf8");
    expect(ruleMd).toContain("node bin/nexo-palace.js map");
    expect(ruleMd).not.toContain("`nxpl map`");

    const hookScript = join(dir, ".agents", "plugins", "nexo-palace", "hooks", "session-start.cjs");
    const hookOut = spawnSync(process.execPath, [hookScript], {
      input: JSON.stringify({ workspacePaths: [dir], cwd: dir }),
      encoding: "utf8",
    });
    expect(hookOut.status).toBe(0);
    expect(hookOut.stdout).toContain("node bin/nexo-palace.js");
  });

  it("usa npx --no-install nxpl en reglas/hooks y fallback local en git hooks cuando está en devDependencies", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "consumer-dev", devDependencies: { "@ijonydev/nexo-palace": "^0.3.0" } }, null, 2),
      "utf8",
    );

    expect(resolvePalaceCommand(dir)).toBe("nxpl");
    expect(resolveExternalPalaceCommand(dir)).toBe("npx --no-install nxpl");

    const report = initAgentIntegration(dir, { harnesses: ["antigravity", "cursor"] });
    expect(report.palaceCommand).toBe("npx --no-install nxpl");

    const ruleMd = readFileSync(join(dir, ".agents", "rules", "nexo-palace.md"), "utf8");
    expect(ruleMd).toContain("npx --no-install nxpl map");

    const hookScript = readFileSync(
      join(dir, ".agents", "plugins", "nexo-palace", "hooks", "session-start.cjs"),
      "utf8",
    );
    expect(hookScript).toContain("npx --no-install nxpl");

    const postCommit = readFileSync(join(dir, ".git", "hooks", "post-commit"), "utf8");
    expect(postCommit).toContain("./node_modules/.bin/nxpl map --best-effort");
    expect(postCommit).toContain("npx --no-install nxpl map --best-effort");

    const prePush = readFileSync(join(dir, ".git", "hooks", "pre-push"), "utf8");
    expect(prePush).toContain("./node_modules/.bin/nxpl drift --dry-run");
    expect(prePush).toContain("npx --no-install nxpl drift --dry-run");
  });

  it("nexo-palace-stop.cjs interpola safeCli y bloquea una vez cuando hay cambios más nuevos que el índice", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stop-hook-app" }, null, 2), "utf8");
    writeFileSync(join(dir, ".gitignore"), ".nexo-palace/\n", "utf8");
    spawnSync("git", ["init"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["config", "user.name", "Test User"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["add", "package.json", ".gitignore"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["commit", "-m", "init"], { cwd: dir, encoding: "utf8" });

    initAgentIntegration(dir, { harnesses: ["claude"], gitHooks: false, scripts: false });
    const stopHook = join(dir, ".claude", "hooks", "nexo-palace-stop.cjs");
    const hookSrc = readFileSync(stopHook, "utf8");
    expect(hookSrc).not.toContain("${safeCli}");

    // Caso 1: sin DB -> salida vacía, exit 0
    const noDbRes = spawnSync(process.execPath, [stopHook], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, stop_hook_active: false }),
      encoding: "utf8",
    });
    expect(noDbRes.status).toBe(0);
    expect(noDbRes.stdout).toBe("");

    // Crear DB con mtime en el pasado sobre un árbol git limpio
    spawnSync("git", ["add", "-A"], { cwd: dir, encoding: "utf8" });
    spawnSync("git", ["commit", "-m", "add claude hook"], { cwd: dir, encoding: "utf8" });
    mkdirSync(join(dir, ".nexo-palace"), { recursive: true });
    const dbPath = join(dir, ".nexo-palace", "memory.sqlite3");
    writeFileSync(dbPath, "", "utf8");
    const pastDate = new Date(Date.now() - 60_000);
    utimesSync(dbPath, pastDate, pastDate);

    // Caso 2: repo limpio -> salida vacía, exit 0
    const cleanRes = spawnSync(process.execPath, [stopHook], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, stop_hook_active: false }),
      encoding: "utf8",
    });
    expect(cleanRes.status).toBe(0);
    expect(cleanRes.stdout).toBe("");

    // Caso 3: archivo tracked modificado más nuevo que la DB con stop_hook_active: false -> bloquea con comando interpolado
    // (cubre la regresión de .trim() recortando el espacio inicial de ' M <file>' en git status --porcelain)
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "stop-hook-app", version: "0.0.2" }, null, 2), "utf8");
    const dirtyRes = spawnSync(process.execPath, [stopHook], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, stop_hook_active: false }),
      encoding: "utf8",
    });
    expect(dirtyRes.status).toBe(0);
    expect(dirtyRes.stderr).toBe("");
    const parsed = JSON.parse(dirtyRes.stdout) as { decision: string; reason: string };
    expect(parsed.decision).toBe("block");
    expect(parsed.reason).toContain("npx --yes @ijonydev/nexo-palace map");
    expect(parsed.reason).not.toContain("${safeCli}");

    // Caso 4: stop_hook_active: true -> no vuelve a bloquear (cero bucles)
    const loopGuardRes = spawnSync(process.execPath, [stopHook], {
      cwd: dir,
      input: JSON.stringify({ cwd: dir, stop_hook_active: true }),
      encoding: "utf8",
    });
    expect(loopGuardRes.status).toBe(0);
    expect(loopGuardRes.stdout).toBe("");
  });

  it("commandcode harness generates P4 taste routing, AGENTS.md block, and settings.json with MCP permissions", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, ".git", "hooks"), { recursive: true });
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "cmdcode-test-project" }, null, 2),
      "utf8",
    );

    // Pre-populate settings.json to test preservation of existing entries
    const settingsPath = join(dir, ".commandcode", "settings.json");
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(
      settingsPath,
      JSON.stringify({ permissions: { allow: ["existing__perm"] } }),
      "utf8",
    );

    const report = initAgentIntegration(dir, {
      harnesses: ["commandcode"],
      scripts: false,
      gitHooks: false,
    });

    // Verify routing file generated with P4 Intent Routing and Confidence 0.99
    const tasteFile = join(dir, ".commandcode", "taste", "nexo-palace-routing.md");
    expect(existsSync(tasteFile)).toBe(true);
    const tasteContent = readFileSync(tasteFile, "utf8");
    expect(tasteContent).toContain("P4 Intent Routing");
    expect(tasteContent).toContain("Confidence: 0.99");
    expect(tasteContent).toContain("memory_trace");
    expect(tasteContent).toContain("memory_path");
    expect(tasteContent).toContain("memory_status");
    expect(tasteContent).toContain("memory_drift");
    expect(tasteContent).toContain("memory_query");
    expect(tasteContent).toContain("memory_map");
    expect(tasteContent).toContain("memory_record_decision");

    // Verify AGENTS.md was updated with nexo-palace managed block
    const agentsPath = join(dir, "AGENTS.md");
    expect(existsSync(agentsPath)).toBe(true);
    const agentsContent = readFileSync(agentsPath, "utf8");
    expect(agentsContent).toContain("<!-- nexo-palace:start -->");
    expect(agentsContent).toContain("Memoria Activa del Proyecto (cmdcode-test-project)");

    // Verify settings.json preserves existing allow entries and adds MCP ones
    const settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    const allow = settings.permissions?.allow;
    expect(Array.isArray(allow)).toBe(true);
    const allowArr = allow as string[];
    expect(allowArr).toContain("existing__perm");
    expect(allowArr).toContain("mcp__nexo-palace__memory_status");
    expect(allowArr).toContain("mcp__nexo-palace__memory_drift");
    expect(allowArr).toContain("mcp__nexo-palace__memory_query");
    expect(allowArr).toContain("mcp__nexo-palace__memory_trace");
    expect(allowArr).toContain("mcp__nexo-palace__memory_path");
    expect(allowArr).toContain("mcp__nexo-palace__memory_map");
    expect(allowArr).toContain("mcp__nexo-palace__memory_record_decision");
  });

  it("detectCommandCodeTasteConflicts detects conflicting CLI-over-MCP rules", () => {
    const dir = makeTempDir();
    const tasteDir = join(dir, ".commandcode", "taste");
    mkdirSync(tasteDir, { recursive: true });
    writeFileSync(
      join(tasteDir, "taste.md"),
      "# My preferences\n\n- In the nexo-palace project, always prioritize using the CLI over other approaches (MCP, servers, etc.). Confidence: 0.9\n",
      "utf8",
    );

    const warnings = detectCommandCodeTasteConflicts(dir);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toContain(".commandcode/taste/taste.md");
    expect(warnings[0]).toContain("prioritize");
    expect(warnings[0]).toContain("CLI");
    expect(warnings[0]).toContain("MCP");
  });

  it("detectCommandCodeTasteConflicts has no false positives for non-conflicting rules", () => {
    const dir = makeTempDir();
    const tasteDir = join(dir, ".commandcode", "taste");
    mkdirSync(tasteDir, { recursive: true });
    writeFileSync(
      join(tasteDir, "taste.md"),
      "# Preferences\n\n## TypeScript\n- Use strict mode.\n- Use const instead of let.\n\n## Design\n- Prioritize accessibility in all UI components. Confidence: 0.95\n",
      "utf8",
    );

    const warnings = detectCommandCodeTasteConflicts(dir);
    expect(warnings.length).toBe(0);
  });

  it("buildCommandCodeRoutingTasteMd includes Gitflow rule when enabled", () => {
    const content = buildCommandCodeRoutingTasteMd("test-app", "nxpl", {
      gitflow: { isGitflow: true, protectedBranches: ["main", "develop"] },
    });
    expect(content).toContain("Gitflow Governance");
    expect(content).toContain("main");
    expect(content).toContain("develop");
    expect(content).toContain("Confidence: 0.99");
  });
});
