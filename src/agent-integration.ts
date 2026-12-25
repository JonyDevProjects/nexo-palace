/**
 * Nexo-Palace — Generador de integración para agentes y automatización del ciclo de vida.
 *
 * Cubre los ejes de adopción en proyectos:
 *   - Reglas operativas multi-harness (Antigravity, Cursor, Claude Code, Copilot).
 *   - Plugin de workspace para Antigravity (manifest, mcp_config, rules, skill y SessionStart hook).
 *   - Scripts npm en `package.json` (`palace:map`, `palace:drift`, `palace:stats`).
 *   - Git hooks seguros (`post-commit` con `map --best-effort` y `pre-push` con `drift`).
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { TOOL_DOCS } from "./tool-catalog.ts";
import { PACKAGE_VERSION } from "./version.ts";
import {
  isCommandAvailable,
  isSelfHostingRepo,
  readJsonFileSecure,
  resolveMcpServerConfig,
} from "./installer.ts";

export const HARNESS_IDS = ["antigravity", "cursor", "claude", "copilot", "commandcode"] as const;
export type HarnessId = (typeof HARNESS_IDS)[number];

export interface FileChangeEntry {
  path: string;
  action: "created" | "updated" | "unchanged" | "skipped";
  kind: "rule" | "plugin" | "scripts" | "git-hook";
  reason?: string;
}

export interface InitAgentOptions {
  /** Harnesses a configurar; por defecto se autodetectan (con fallback a antigravity, cursor, claude). */
  harnesses?: HarnessId[];
  /** Si es true, añade scripts `palace:*` a `package.json` cuando exista. */
  scripts?: boolean;
  /** Si es true, instala Git hooks (`post-commit` y `pre-push`). */
  gitHooks?: boolean;
  /** Si es true, incluye `hooks.json` (`SessionStart`) en el plugin de Antigravity. */
  agentHooks?: boolean;
  /** Si es true, el hook `pre-push` usa `drift --strict` (falla si hay deriva). */
  strictHooks?: boolean;
  /** Sobrescribe scripts existentes si ya estaban definidos. */
  force?: boolean;
  /** Simula todos los cambios sin escribir en disco. */
  dryRun?: boolean;
}

export interface InitAgentReport {
  projectRoot: string;
  projectName: string;
  harnesses: HarnessId[];
  palaceCommand: string;
  changes: FileChangeEntry[];
  warnings?: string[];
}

/**
 * Inserta o actualiza un bloque delimitado por marcadores dentro de un archivo
 * existente sin destruir contenido previo escrito por el equipo.
 */
export function upsertManagedBlock(
  existing: string,
  markerId: string,
  blockContent: string,
  style: "html" | "hash" = "html",
): string {
  const startMarker = style === "html" ? `<!-- ${markerId}:start -->` : `# --- ${markerId}:start ---`;
  const endMarker = style === "html" ? `<!-- ${markerId}:end -->` : `# --- ${markerId}:end ---`;
  const wrapped = `${startMarker}\n${blockContent.trimEnd()}\n${endMarker}`;

  const startIdx = existing.indexOf(startMarker);
  const endIdx = existing.indexOf(endMarker);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = existing.slice(0, startIdx).replace(/\s+$/, "");
    const after = existing.slice(endIdx + endMarker.length).replace(/^\s+/, "");
    const parts = [before, wrapped, after].filter((p) => p.length > 0);
    return `${parts.join("\n\n")}\n`;
  }

  const trimmed = existing.trimEnd();
  if (!trimmed) return `${wrapped}\n`;
  return `${trimmed}\n\n${wrapped}\n`;
}

/** Escribe un archivo si su contenido cambió y registra el resultado. */
function writeTextIfChanged(
  absPath: string,
  relPath: string,
  content: string,
  kind: FileChangeEntry["kind"],
  dryRun: boolean,
  mode?: number,
): FileChangeEntry {
  const existed = existsSync(absPath);
  if (existed) {
    const current = readFileSync(absPath, "utf8");
    if (current === content) {
      return { path: relPath, action: "unchanged", kind };
    }
  }

  if (!dryRun) {
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
    if (mode !== undefined) {
      try {
        chmodSync(absPath, mode);
      } catch {
        /* ignorar sistemas sin chmod POSIX */
      }
    }
  }

  return { path: relPath, action: existed ? "updated" : "created", kind };
}

/** Detecta los harnesses presentes en el proyecto o máquina. */
export function detectHarnesses(projectRoot: string): HarnessId[] {
  const detected: HarnessId[] = [];

  if (
    existsSync(join(projectRoot, ".agents")) ||
    existsSync(join(projectRoot, ".agent")) ||
    existsSync(join(projectRoot, "GEMINI.md")) ||
    existsSync(join(projectRoot, "AGENTS.md")) ||
    isCommandAvailable("agy")
  ) {
    detected.push("antigravity");
  }

  if (
    existsSync(join(projectRoot, ".cursor")) ||
    existsSync(join(projectRoot, ".cursorrules")) ||
    isCommandAvailable("cursor")
  ) {
    detected.push("cursor");
  }

  if (
    existsSync(join(projectRoot, ".claude")) ||
    existsSync(join(projectRoot, "CLAUDE.md")) ||
    isCommandAvailable("claude")
  ) {
    detected.push("claude");
  }

  if (existsSync(join(projectRoot, ".github"))) {
    detected.push("copilot");
  }

  if (
    existsSync(join(projectRoot, ".commandcode")) ||
    isCommandAvailable("commandcode")
  ) {
    detected.push("commandcode");
  }

  return detected.length > 0 ? detected : ["antigravity", "cursor", "claude"];
}

export interface GitflowInfo {
  isGitflow: boolean;
  protectedBranches: string[];
}

/**
 * Detecta si el repositorio utiliza Gitflow (ramas `develop` y `main`/`master`).
 */
export function detectGitflow(projectRoot: string): GitflowInfo {
  if (!existsSync(join(projectRoot, ".git"))) {
    return { isGitflow: false, protectedBranches: [] };
  }

  const runGit = (args: string[]): string | null => {
    try {
      return execFileSync("git", args, {
        cwd: projectRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      }).trim();
    } catch {
      return null;
    }
  };

  const branchesRaw = runGit(["branch", "-a", "--format=%(refname:short)"]);
  if (!branchesRaw) {
    return { isGitflow: false, protectedBranches: [] };
  }

  const names = new Set(
    branchesRaw
      .split(/\r?\n/)
      .map((line) => line.trim().replace(/^origin\//, ""))
      .filter(Boolean),
  );

  const hasDevelop = names.has("develop");
  const hasMain = names.has("main");
  const hasMaster = names.has("master");
  const protectedBranches: string[] = [];
  if (hasMain) protectedBranches.push("main");
  if (hasMaster) protectedBranches.push("master");
  if (hasDevelop) protectedBranches.push("develop");

  return {
    isGitflow: hasDevelop && (hasMain || hasMaster),
    protectedBranches,
  };
}

/** Generates the P4 Intent Routing matrix as high-priority CommandCode taste rules. */
export function buildCommandCodeRoutingTasteMd(
  projectName: string,
  palaceCommand: string,
  options: { gitflow?: GitflowInfo } = {},
): string {
  const lines: string[] = [
    `# Nexo-Palace — P4 Intent Routing for ${projectName}`,
    "",
    "**Priority: HIGH** — These rules override conflicting preferences so MCP deep-graph tools work correctly.",
    "",
    "## Deep Graph Operations",
    "- For deep graph operations (`memory_trace`, `memory_path`, impact/dependency analysis, traceability), ALWAYS call the `nexo-palace` MCP tools (`memory_trace`, `memory_path`) FIRST instead of CLI, `grep`, or sequential `read_file`. Confidence: 0.99",
    "",
    "## Project Health / Status Checks",
    `- For project health/status checks, ALWAYS call \`memory_status({})\` and \`memory_drift({ dryRun: true })\` via MCP (never \`memory_trace\` for status). Confidence: 0.99`,
    "",
    "## Documentation / Decision Lookups",
    `- For documentation/decision lookups, use \`memory_query({ query, scope, limit: 3, includeContent: false })\` via MCP before blind file scans. Confidence: 0.99`,
    "",
    "## Synchronization / Decision Recording",
    `- After editing files or making architectural decisions, ALWAYS call \`memory_map()\` to sync the graph and \`memory_record_decision(kind:...)\` to log findings. Confidence: 0.99`,
  ];

  if (options.gitflow?.isGitflow) {
    const protectedList = options.gitflow.protectedBranches.map((b) => `\`${b}\``).join(" / ");
    lines.push(
      "",
      "## Gitflow Governance",
      `- This repository uses Gitflow (protected branches: ${protectedList}). NEVER commit directly to \`develop\`, \`main\`, or \`master\`. Create a \`feature/<name>\` or \`fix/<name>\` branch first. Confidence: 0.99`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

/** Detects contradictory rules in `.commandcode/taste/*.md` files. */
export function detectCommandCodeTasteConflicts(projectRoot: string): string[] {
  const tasteDir = join(projectRoot, ".commandcode", "taste");
  const warnings: string[] = [];

  if (!existsSync(tasteDir)) return warnings;

  const entries = readdirSync(tasteDir);
  const mdFiles = entries.filter((f) => f.endsWith(".md"));

  for (const file of mdFiles) {
    const absPath = join(tasteDir, file);
    const stat = statSync(absPath);
    if (!stat.isFile()) continue;

    const content = readFileSync(absPath, "utf8");
    const relPath = join(".commandcode", "taste", file);

    // English patterns
    const preferPatterns = [
      /(prioriti[sz]e|prefer|always\s+use).{0,60}\bcli\b.{0,60}(over|instead\s+of).{0,40}\bmcp\b/i,
      /(avoid|never\s+use|do\s+not\s+use|disable|no\s+uses?).{0,40}\bmcp\b/i,
    ];

    // Spanish patterns
    const spanishPatterns = [
      /(prioriza|prefiere|usa\s+siempre).{0,60}\bcli\b.{0,60}(sobre|en\s+lugar\s+de|en\s+vez\s+de).{0,40}\bmcp\b/i,
      /(evita|no\s+uses?|deshabilita).{0,40}\bmcp\b/i,
    ];

    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      for (const pattern of [...preferPatterns, ...spanishPatterns]) {
        if (pattern.test(trimmed)) {
          warnings.push(
            `${relPath}: "${trimmed}" — Contradicts using MCP deep-graph tools. Remove or lower confidence so MCP tools like memory_trace and memory_path are usable for Nexo-Palace operations.`,
          );
        }
      }
    }
  }

  return warnings;
}

/** Compact benchmark-driven routing examples for protocol markdown. */
const ROUTING_GUIDANCE = [
  "## 0. Matriz de Intent Routing (benchmark-driven)",
  "- deep graph ops (`memory_trace`, `memory_path`, impact/dependency tracing) -> **SIEMPRE prefer MCP call**",
  "- simple lookups / doc scans -> usa `memory_query` con `includeContent: false` / `limit:3` / `scope:\"doc\"` o `read` directo cuando ya sabes el path exacto",
  "- health/status -> `memory_status({})` (nunca `memory_trace` para estado general)",
  "- ejemplos compactos: `memory_query({query:\"EPC\",scope:\"doc\",limit:3})` · `memory_trace({entity:\"src/auth.ts\",depth:1})` · `memory_drift({dryRun:true})`",
  "",
];

/** Genera la directiva de protocolo de memoria activa de Nexo-Palace. */
export function buildAgentProtocolMarkdown(
  projectName: string,
  palaceCommand = "nxpl",
  options: { gitflow?: GitflowInfo } = {},
): string {
  const explorationDocs = TOOL_DOCS.filter((d) => d.phase === 1 || d.phase === 2);
  const lifecycleDocs = TOOL_DOCS.filter((d) => d.phase === 3);
  const gitflow = options.gitflow;

  const lines = [
    `# Memoria Activa del Proyecto (${projectName}) — Nexo-Palace`,
    "",
    "Este repositorio cuenta con el servidor MCP `nexo-palace` (índice híbrido semántico + léxico y grafo de trazabilidad).",
    ...ROUTING_GUIDANCE,
    "## 1. Matriz de Decisión por Intención",
    ...explorationDocs.map((d) => `- **${d.intent}:** ${d.guidance}`),
    `- **Respaldo CLI (si \`memory_*\` no está en tus herramientas MCP activas):** no fuerces la llamada MCP; usa \`${palaceCommand} stats\`, \`${palaceCommand} drift --dry-run\`, \`${palaceCommand} query "<texto>" --scope doc --limit 3 [--no-content] [--sort recent]\` o \`${palaceCommand} trace "<entidad>" --depth 1\`.`,
    "",
    "## 2. Registro, Sincronización y Cierre",
    ...lifecycleDocs.map((d) => `- **${d.intent}:** ${d.guidance}`),
    "- **Pre-Response Gate (*Definition of Done*):** antes de entregar la respuesta final, si durante la sesión investigaste una causa raíz, descubriste un workaround o restricción no obvia, acordaste una convención o tomaste una decisión técnica/de arquitectura (incluso sin editar código), invoca `memory_record_decision` (`kind`: `decision` | `finding` | `workaround` | `convention`); si editaste archivos, ejecuta `memory_map`. Regla anti-ruido: no registres consultas triviales de solo lectura sin hallazgo nuevo.",
    `- **Respaldo CLI:** \`${palaceCommand} decide --kind <decision|finding|workaround|convention> --context "<ctx>" --decision "<res>"\`, \`${palaceCommand} map\`, \`${palaceCommand} drift --dry-run\` y \`${palaceCommand} sync-session\`.`,
  ];

  if (gitflow?.isGitflow) {
    const protectedList = gitflow.protectedBranches.map((b) => `\`${b}\``).join(" / ");
    lines.push(
      "",
      "## 3. Gobernanza Gitflow",
      `- Este repositorio usa Gitflow (ramas protegidas: ${protectedList}).`,
      "- **NO edites ni hagas commits directamente en `develop`, `main` o `master`.** Crea siempre una rama `feature/<nombre>` o `fix/<nombre>` antes de modificar código.",
      "- Verifica la rama activa (`git branch --show-current` o `memory_status`) antes de empezar cambios.",
    );
  }

  lines.push("");
  return lines.join("\n");
}

/** Genera la regla `.mdc` de Cursor con `alwaysApply: true`. */
export function buildCursorRuleMdc(
  projectName: string,
  palaceCommand = "nxpl",
  options: { gitflow?: GitflowInfo } = {},
): string {
  return [
    "---",
    `description: Protocolo obligatorio de memoria activa con Nexo-Palace MCP para ${projectName}`,
    "alwaysApply: true",
    "---",
    "",
    buildAgentProtocolMarkdown(projectName, palaceCommand, options).trimEnd(),
    "",
  ].join("\n");
}

/** Genera el `SKILL.md` para descubrimiento progresivo en Antigravity / agentes compatibles. */
function buildAntigravitySkillMd(
  projectName: string,
  palaceCommand = "nxpl",
  options: { gitflow?: GitflowInfo } = {},
): string {
  return [
    "---",
    "name: nexo-palace",
    "description: >-",
    `  Consult project requirements, architecture, traceability graph, and record decisions for ${projectName} using Nexo-Palace MCP.`,
    "  Use BEFORE mass grep/file reads and AFTER code edits to keep memory synchronized.",
    "---",
    "",
    buildAgentProtocolMarkdown(projectName, palaceCommand, options).trimEnd(),
    "",
  ].join("\n");
}

/**
 * Construye el script `hooks/session-start.cjs` del plugin de Antigravity.
 * Usa un fichero `.cjs` dedicado en lugar de `node -e` inline para evitar
 * problemas de escaping entre `sh -c` (Unix) y `cmd /c` (Windows).
 */
function buildAntigravitySessionHookScript(palaceCommand = "nxpl"): string {
  const safeCli = palaceCommand.replace(/'/g, "\\'");
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { execFileSync } = require('node:child_process');",
    "",
    "function checkStaleness(root, dbPath) {",
    "  const reasons = [];",
    "  let dbMtimeMs = 0;",
    "  try { dbMtimeMs = fs.statSync(dbPath).mtimeMs; } catch { return reasons; }",
    "  try {",
    "    const porcelain = execFileSync('git', ['status', '--porcelain'], {",
    "      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000",
    "    }).trim();",
    "    if (porcelain) {",
    "      const count = porcelain.split('\\n').filter(Boolean).length;",
    "      reasons.push(`${count} archivo(s) con cambios locales`);",
    "    }",
    "    const headDate = execFileSync('git', ['log', '-1', '--format=%cI'], {",
    "      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000",
    "    }).trim();",
    "    if (headDate && Date.parse(headDate) > dbMtimeMs + 1000) {",
    "      reasons.push('último commit posterior al índice');",
    "    }",
    "  } catch {",
    "    // Ignorar si no es repo Git o git no está disponible",
    "  }",
    "  return reasons;",
    "}",
    "",
    "let raw = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => { raw += chunk; });",
    "process.stdin.on('end', () => {",
    "  let root = process.cwd();",
    "  try {",
    "    const payload = JSON.parse(raw || '{}');",
    "    if (Array.isArray(payload.workspacePaths) && payload.workspacePaths[0]) {",
    "      root = payload.workspacePaths[0];",
    "    } else if (payload.cwd) {",
    "      root = payload.cwd;",
    "    }",
    "  } catch {",
    "    // Ignorar payload inválido y usar cwd",
    "  }",
    "",
    "  const dbPath = path.join(root, '.nexo-palace', 'memory.sqlite3');",
    "  const dbExists = fs.existsSync(dbPath);",
    "  const staleReasons = dbExists ? checkStaleness(root, dbPath) : [];",
    "  const staleHint = staleReasons.length > 0",
    `    ? \` Índice posiblemente desactualizado (\${staleReasons.join(', ')}): considera ejecutar memory_map() o \\\`${safeCli} map\\\`.\``,
    "    : '';",
    "  const closingHint = ' Cierre autónomo: si hallas una causa raíz, workaround, restricción o decisión no obvia (incluso sin editar código), regístrala con memory_record_decision(kind:...); si editas archivos, ejecuta memory_map().';",
    "  const msg = dbExists",
    `    ? 'Nexo-Palace activo. MCP (si memory_* está disponible): estado -> memory_status() + memory_drift(dryRun:true) [NO memory_trace]; docs/decisiones -> memory_query(query, scope:"doc"|"decision", limit:3, includeContent?:false, sort?:"recent"); código/símbolos -> memory_trace(entity, depth:1); registro/cierre -> memory_record_decision(), memory_map(). Respaldo CLI (sin leer SKILL.md ni --help): \`${safeCli} stats\` | \`${safeCli} drift --dry-run\` | \`${safeCli} query "<q>" --scope doc --limit 3 [--no-content] [--sort recent]\` | \`${safeCli} trace "<entidad>" --depth 1\` | \`${safeCli} map\`.' + staleHint + closingHint`,
    `    : 'Nexo-Palace plugin instalado, pero aún no existe .nexo-palace/memory.sqlite3. Ejecuta memory_map() (si está disponible en tus herramientas MCP activas) o \`${safeCli} map\` para indexar el proyecto.';`,
    "",
    "  process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: msg } }] }));",
    "});",
    "",
  ].join("\n");
}

/**
 * Construye el hook `Stop` para Claude Code (`.claude/hooks/nexo-palace-stop.cjs`).
 * Recuerda una sola vez (respetando `stop_hook_active`) sincronizar `memory_map`
 * y evaluar `memory_record_decision` cuando hay cambios locales sin indexar.
 */
function buildClaudeStopHookScript(palaceCommand = "nxpl"): string {
  const safeCli = palaceCommand.replace(/'/g, "\\'");
  return [
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    "const { execFileSync } = require('node:child_process');",
    "",
    "let raw = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', (chunk) => { raw += chunk; });",
    "process.stdin.on('end', () => {",
    "  let payload = {};",
    "  try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }",
    "  if (payload.stop_hook_active) return;",
    "",
    "  const root = payload.cwd || process.cwd();",
    "  const dbPath = path.join(root, '.nexo-palace', 'memory.sqlite3');",
    "  if (!fs.existsSync(dbPath)) return;",
    "",
    "  let dbMtimeMs = 0;",
    "  try { dbMtimeMs = fs.statSync(dbPath).mtimeMs; } catch { return; }",
    "",
    "  let dirtyLines = [];",
    "  try {",
    "    const out = execFileSync('git', ['status', '--porcelain'], {",
    "      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000",
    "    }).trimEnd();",
    "    dirtyLines = out ? out.split('\\n').filter(Boolean) : [];",
    "  } catch {",
    "    return;",
    "  }",
    "",
    "  const newerFiles = dirtyLines",
    "    .map((line) => line.slice(3).trim().split(' -> ').pop())",
    "    .filter(Boolean)",
    "    .filter((rel) => {",
    "      try { return fs.statSync(path.join(root, rel)).mtimeMs > dbMtimeMs + 1000; } catch { return false; }",
    "    });",
    "",
    "  if (newerFiles.length === 0) return;",
    "",
    `  const reason = \`Nexo-Palace: detectados \${newerFiles.length} archivo(s) modificados tras el último índice. Antes de cerrar, sincroniza con memory_map() (o \\\`${safeCli} map\\\`) y registra decisiones/hallazgos relevantes con memory_record_decision().\`;`,
    "  process.stdout.write(JSON.stringify({ decision: 'block', reason }));",
    "});",
    "",
  ].join("\n");
}

/** Fusiona el hook `Stop` de Nexo-Palace en `.claude/settings.json` sin destruir hooks previos. */
function upsertClaudeStopHookSettings(settingsPath: string, dryRun: boolean): FileChangeEntry {
  const relPath = ".claude/settings.json";
  const hookCommand = "node .claude/hooks/nexo-palace-stop.cjs";
  let existing: Record<string, unknown> = {};
  const existed = existsSync(settingsPath);
  if (existed) {
    try {
      existing = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
    } catch {
      return {
        path: relPath,
        action: "skipped",
        kind: "rule",
        reason: "No se pudo parsear .claude/settings.json existente",
      };
    }
  }

  const hooks = ((existing.hooks as Record<string, unknown> | undefined) ?? {}) as Record<string, unknown>;
  const stopList = Array.isArray(hooks.Stop) ? (hooks.Stop as Array<Record<string, unknown>>) : [];
  const alreadyPresent = stopList.some((entry) => {
    const inner = Array.isArray(entry.hooks) ? (entry.hooks as Array<Record<string, unknown>>) : [];
    return inner.some((h) => typeof h.command === "string" && h.command.includes("nexo-palace-stop.cjs"));
  });

  if (alreadyPresent) {
    return { path: relPath, action: "unchanged", kind: "rule" };
  }

  hooks.Stop = [
    ...stopList,
    {
      hooks: [
        {
          type: "command",
          command: hookCommand,
          timeout: 5,
        },
      ],
    },
  ];
  existing.hooks = hooks;
  const content = `${JSON.stringify(existing, null, 2)}\n`;
  if (!dryRun) {
    mkdirSync(dirname(settingsPath), { recursive: true });
    writeFileSync(settingsPath, content, "utf8");
  }
  return { path: relPath, action: existed ? "updated" : "created", kind: "rule" };
}

/** Construye el manifiesto `hooks.json` (`SessionStart`) para Antigravity. */
function buildAntigravityHooksJson(): string {
  const hooks = {
    "nexo-palace-session-bootstrap": {
      SessionStart: [
        {
          type: "command",
          command: "node ./hooks/session-start.cjs",
          timeout: 5,
        },
      ],
    },
  };
  return `${JSON.stringify(hooks, null, 2)}\n`;
}

/** Determina el comando apropiado para invocar Nexo-Palace en scripts y git hooks. */
export function resolvePalaceCommand(projectRoot: string): string {
  if (isSelfHostingRepo(projectRoot)) {
    return "node bin/nexo-palace.js";
  }
  const pkgPath = join(projectRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = readJsonFileSecure(pkgPath) as {
        name?: string;
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      if (pkg.name === "@ijonydev/nexo-palace" && existsSync(join(projectRoot, "bin", "nexo-palace.js"))) {
        return "node bin/nexo-palace.js";
      }
      if (pkg.dependencies?.["@ijonydev/nexo-palace"] || pkg.devDependencies?.["@ijonydev/nexo-palace"]) {
        return "nxpl";
      }
    } catch {
      /* fallback a npx */
    }
  }
  return "npx --yes @ijonydev/nexo-palace";
}

/**
 * Determina el comando apropiado para invocar Nexo-Palace desde shells externas
 * (reglas de agentes, hooks y Git hooks), donde `./node_modules/.bin` no está en `$PATH`.
 */
export function resolveExternalPalaceCommand(projectRoot: string): string {
  const cmd = resolvePalaceCommand(projectRoot);
  return cmd === "nxpl" ? "npx --no-install nxpl" : cmd;
}

function formatGitHookCommand(cmd: string, args: string, suffix = ""): string {
  if (cmd !== "npx --no-install nxpl") {
    return `${cmd} ${args}${suffix}`;
  }
  return [
    "if [ -x ./node_modules/.bin/nxpl ]; then",
    `  ./node_modules/.bin/nxpl ${args}${suffix}`,
    "else",
    `  npx --no-install nxpl ${args}${suffix}`,
    "fi",
  ].join("\n");
}

/** Añade los scripts `palace:map`, `palace:drift` y `palace:stats` a `package.json`. */
export function ensurePackageScripts(
  projectRoot: string,
  options: { dryRun?: boolean; force?: boolean } = {},
): FileChangeEntry {
  const pkgPath = join(projectRoot, "package.json");
  if (!existsSync(pkgPath)) {
    return {
      path: "package.json",
      action: "skipped",
      kind: "scripts",
      reason: "No existe package.json en la raíz del proyecto",
    };
  }

  const raw = readFileSync(pkgPath, "utf8");
  const pkg = JSON.parse(raw) as Record<string, unknown>;
  const scripts = ((pkg.scripts as Record<string, string> | undefined) ?? {});
  const cmd = resolvePalaceCommand(projectRoot);

  const desired: Record<string, string> = {
    "palace:map": `${cmd} map`,
    "palace:drift": `${cmd} drift --dry-run`,
    "palace:stats": `${cmd} stats`,
  };

  let modified = false;
  for (const [key, value] of Object.entries(desired)) {
    if (!(key in scripts) || (options.force && scripts[key] !== value)) {
      scripts[key] = value;
      modified = true;
    }
  }

  if (!modified) {
    return { path: "package.json", action: "unchanged", kind: "scripts" };
  }

  pkg.scripts = scripts;
  if (!options.dryRun) {
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  }
  return { path: "package.json", action: "updated", kind: "scripts" };
}

/** Instala Git hooks seguros en `.husky/` o `.git/hooks/`. */
export function installGitHooks(
  projectRoot: string,
  options: { dryRun?: boolean; strict?: boolean } = {},
): FileChangeEntry[] {
  const dryRun = options.dryRun ?? false;
  const huskyDir = join(projectRoot, ".husky");
  const gitHooksDir = join(projectRoot, ".git", "hooks");

  let targetDir: string;
  let relPrefix: string;
  if (existsSync(huskyDir)) {
    targetDir = huskyDir;
    relPrefix = ".husky";
  } else if (existsSync(join(projectRoot, ".git"))) {
    targetDir = gitHooksDir;
    relPrefix = ".git/hooks";
  } else {
    return [
      {
        path: ".git/hooks",
        action: "skipped",
        kind: "git-hook",
        reason: "No se detectó repositorio Git (.git ni .husky)",
      },
    ];
  }

  const cmd = resolveExternalPalaceCommand(projectRoot);

  // `post-commit` usa `--best-effort`: actualiza el grafo preservando el proveedor
  // existente y sin bloquear el commit si el proveedor remoto/local está apagado.
  const postCommitBlock = [
    "# Sincroniza la memoria de Nexo-Palace tras el commit sin destruir vectores",
    formatGitHookCommand(cmd, "map --best-effort", " >/dev/null 2>&1 || true"),
  ].join("\n");

  const postMergeBlock = [
    "# Sincroniza la memoria de Nexo-Palace e importa episodios compartidos tras pull/merge",
    formatGitHookCommand(cmd, "map --best-effort", " >/dev/null 2>&1 || true"),
    "if [ -f docs/episodes.jsonl ]; then",
    `  ${formatGitHookCommand(cmd, "import", " >/dev/null 2>&1 || true").replace(/\n/g, "\n  ")}`,
    "fi",
  ].join("\n");

  const driftArgs = options.strict ? "drift --strict" : "drift --dry-run";
  const prePushBlock = [
    "# Comprueba si hay requisitos afectados por deriva antes de push",
    formatGitHookCommand(cmd, driftArgs),
  ].join("\n");

  const gitflow = detectGitflow(projectRoot);
  const entries: Array<{ name: string; block: string }> = [
    { name: "post-commit", block: postCommitBlock },
    { name: "post-merge", block: postMergeBlock },
    { name: "pre-push", block: prePushBlock },
  ];

  if (gitflow.isGitflow) {
    const protectedPattern = gitflow.protectedBranches.join("|");
    const preCommitAction = options.strict
      ? [
          `  echo "[nexo-palace] Commit bloqueado: estás en la rama protegida '$BRANCH'." >&2`,
          `  echo "[nexo-palace] Crea una rama feature/<nombre> o fix/<nombre> antes de commitear." >&2`,
          "  exit 1",
        ]
      : [
          `  echo "[nexo-palace] Aviso Gitflow: estás commiteando directamente en '$BRANCH'. Se recomienda usar feature/<nombre> o fix/<nombre>." >&2`,
        ];
    const preCommitBlock = [
      "# Guardarraíl Gitflow para evitar commits directos en ramas protegidas",
      `BRANCH="$(git symbolic-ref --short HEAD 2>/dev/null || true)"`,
      `case "$BRANCH" in`,
      `  ${protectedPattern})`,
      ...preCommitAction,
      "  ;;",
      "esac",
    ].join("\n");
    entries.unshift({ name: "pre-commit", block: preCommitBlock });
  }

  const results: FileChangeEntry[] = [];
  for (const { name, block } of entries) {
    const absPath = join(targetDir, name);
    const relPath = `${relPrefix}/${name}`;
    const existing = existsSync(absPath) ? readFileSync(absPath, "utf8") : "#!/bin/sh\n";
    const next = upsertManagedBlock(existing, "nexo-palace", block, "hash");
    results.push(writeTextIfChanged(absPath, relPath, next, "git-hook", dryRun, 0o755));
  }

  return results;
}

/**
 * Configura `.gitattributes` para que `docs/episodes.jsonl` use `merge=union`,
 * evitando conflictos de merge cuando varios desarrolladores registran episodios en paralelo.
 */
export function ensureGitAttributes(
  projectRoot: string,
  options: { dryRun?: boolean } = {},
): FileChangeEntry {
  const dryRun = options.dryRun ?? false;
  if (!existsSync(join(projectRoot, ".git"))) {
    return {
      path: ".gitattributes",
      action: "skipped",
      kind: "git-hook",
      reason: "No se detectó repositorio Git (.git)",
    };
  }

  const absPath = join(projectRoot, ".gitattributes");
  const existing = existsSync(absPath) ? readFileSync(absPath, "utf8") : "";
  const block = [
    "# Evita conflictos de merge en la memoria episódica compartida (JSONL inmutable por ID)",
    "docs/episodes.jsonl merge=union",
  ].join("\n");
  const next = upsertManagedBlock(existing, "nexo-palace", block, "hash");
  return writeTextIfChanged(absPath, ".gitattributes", next, "git-hook", dryRun);
}

/** Obtiene el nombre del proyecto a partir de `nexo-palace.config.json`, `package.json` o la carpeta. */
function inferProjectName(projectRoot: string): string {
  const palaceCfgPath = join(projectRoot, "nexo-palace.config.json");
  if (existsSync(palaceCfgPath)) {
    try {
      const cfg = readJsonFileSecure(palaceCfgPath) as { projectName?: string };
      if (cfg.projectName?.trim()) return cfg.projectName.trim();
    } catch {
      /* fallback */
    }
  }
  const pkgPath = join(projectRoot, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = readJsonFileSecure(pkgPath) as { name?: string };
      if (pkg.name?.trim()) return pkg.name.trim();
    } catch {
      /* fallback */
    }
  }
  return basename(projectRoot);
}

/**
 * Inicializa la integración completa de Nexo-Palace para agentes de IA en un repositorio:
 * reglas multi-harness, plugin scoped para Antigravity, scripts npm y Git hooks.
 */
export function initAgentIntegration(
  projectRoot: string,
  options: InitAgentOptions = {},
): InitAgentReport {
  const dryRun = options.dryRun ?? false;
  const projectName = inferProjectName(projectRoot);
  const palaceCommand = resolveExternalPalaceCommand(projectRoot);
  const mcpServerConfig = resolveMcpServerConfig(projectRoot);
  const packageVersion = PACKAGE_VERSION;
  const harnesses =
    options.harnesses && options.harnesses.length > 0
      ? [...new Set(options.harnesses)]
      : detectHarnesses(projectRoot);

  const changes: FileChangeEntry[] = [];
  const gitflow = detectGitflow(projectRoot);
  const protocolMd = buildAgentProtocolMarkdown(projectName, palaceCommand, { gitflow });

  for (const harness of harnesses) {
    switch (harness) {
      case "antigravity": {
        // 1. Regla directa de workspace descubierta por Antigravity (.agents/rules/*.md)
        changes.push(
          writeTextIfChanged(
            join(projectRoot, ".agents", "rules", "nexo-palace.md"),
            ".agents/rules/nexo-palace.md",
            protocolMd,
            "rule",
            dryRun,
          ),
        );

        // 2. Plugin scoped de workspace (.agents/plugins/nexo-palace/)
        const pluginDir = join(projectRoot, ".agents", "plugins", "nexo-palace");
        const pluginRel = ".agents/plugins/nexo-palace";

        changes.push(
          writeTextIfChanged(
            join(pluginDir, "plugin.json"),
            `${pluginRel}/plugin.json`,
            `${JSON.stringify(
              {
                name: "nexo-palace",
                description: `Memoria activa de proyecto e índice híbrido para ${projectName}`,
                version: packageVersion,
              },
              null,
              2,
            )}\n`,
            "plugin",
            dryRun,
          ),
        );

        changes.push(
          writeTextIfChanged(
            join(pluginDir, "mcp_config.json"),
            `${pluginRel}/mcp_config.json`,
            `${JSON.stringify({ mcpServers: { "nexo-palace": mcpServerConfig } }, null, 2)}\n`,
            "plugin",
            dryRun,
          ),
        );

        changes.push(
          writeTextIfChanged(
            join(pluginDir, "rules", "AGENTS.md"),
            `${pluginRel}/rules/AGENTS.md`,
            protocolMd,
            "plugin",
            dryRun,
          ),
        );

        changes.push(
          writeTextIfChanged(
            join(pluginDir, "skills", "nexo-palace", "SKILL.md"),
            `${pluginRel}/skills/nexo-palace/SKILL.md`,
            buildAntigravitySkillMd(projectName, palaceCommand, { gitflow }),
            "plugin",
            dryRun,
          ),
        );

        if (options.agentHooks !== false) {
          changes.push(
            writeTextIfChanged(
              join(pluginDir, "hooks", "session-start.cjs"),
              `${pluginRel}/hooks/session-start.cjs`,
              buildAntigravitySessionHookScript(palaceCommand),
              "plugin",
              dryRun,
            ),
          );
          changes.push(
            writeTextIfChanged(
              join(pluginDir, "hooks.json"),
              `${pluginRel}/hooks.json`,
              buildAntigravityHooksJson(),
              "plugin",
              dryRun,
            ),
          );
        }
        break;
      }

      case "cursor": {
        changes.push(
          writeTextIfChanged(
            join(projectRoot, ".cursor", "rules", "nexo-palace.mdc"),
            ".cursor/rules/nexo-palace.mdc",
            buildCursorRuleMdc(projectName, palaceCommand, { gitflow }),
            "rule",
            dryRun,
          ),
        );
        break;
      }

      case "claude": {
        const claudePath = join(projectRoot, "CLAUDE.md");
        const existing = existsSync(claudePath) ? readFileSync(claudePath, "utf8") : "";
        const next = upsertManagedBlock(existing, "nexo-palace", protocolMd, "html");
        changes.push(writeTextIfChanged(claudePath, "CLAUDE.md", next, "rule", dryRun));
        if (options.agentHooks !== false) {
          changes.push(
            writeTextIfChanged(
              join(projectRoot, ".claude", "hooks", "nexo-palace-stop.cjs"),
              ".claude/hooks/nexo-palace-stop.cjs",
              buildClaudeStopHookScript(palaceCommand),
              "plugin",
              dryRun,
            ),
          );
          changes.push(
            upsertClaudeStopHookSettings(join(projectRoot, ".claude", "settings.json"), dryRun),
          );
        }
        break;
      }

      case "copilot": {
        const copilotPath = join(projectRoot, ".github", "copilot-instructions.md");
        const existing = existsSync(copilotPath) ? readFileSync(copilotPath, "utf8") : "";
        const next = upsertManagedBlock(existing, "nexo-palace", protocolMd, "html");
        changes.push(
          writeTextIfChanged(copilotPath, ".github/copilot-instructions.md", next, "rule", dryRun),
        );
        break;
      }

      case "commandcode": {
        const tasteContent = buildCommandCodeRoutingTasteMd(projectName, palaceCommand, { gitflow });
        changes.push(
          writeTextIfChanged(
            join(projectRoot, ".commandcode", "taste", "nexo-palace-routing.md"),
            ".commandcode/taste/nexo-palace-routing.md",
            tasteContent,
            "rule",
            dryRun,
          ),
        );
        changes.push(
          writeTextIfChanged(
            join(projectRoot, "AGENTS.md"),
            "AGENTS.md",
            upsertManagedBlock(
              existsSync(join(projectRoot, "AGENTS.md"))
                ? readFileSync(join(projectRoot, "AGENTS.md"), "utf8")
                : "",
              "nexo-palace",
              protocolMd,
              "html",
            ),
            "rule",
            dryRun,
          ),
        );

        const settingsPath = join(projectRoot, ".commandcode", "settings.json");
        const settingsExisted = existsSync(settingsPath);
        if (!dryRun) {
          let settings: Record<string, unknown> = {};
          if (existsSync(settingsPath)) {
            try {
              settings = JSON.parse(readFileSync(settingsPath, "utf8")) as Record<string, unknown>;
            } catch {
              /* ignore malformed JSON */
            }
          }

          const allow = Array.isArray((settings.permissions as Record<string, unknown>)?.allow)
            ? ((settings.permissions as Record<string, unknown>).allow as string[])
            : [];

          const requiredPerms = [
            "mcp__nexo-palace__memory_status",
            "mcp__nexo-palace__memory_drift",
            "mcp__nexo-palace__memory_query",
            "mcp__nexo-palace__memory_trace",
            "mcp__nexo-palace__memory_path",
            "mcp__nexo-palace__memory_map",
            "mcp__nexo-palace__memory_record_decision",
          ];

          for (const perm of requiredPerms) {
            if (!allow.includes(perm)) {
              (allow as string[]).push(perm);
            }
          }

          if (!settings.permissions) settings.permissions = {};
          (settings.permissions as Record<string, unknown>).allow = [...new Set(allow)];

          mkdirSync(dirname(settingsPath), { recursive: true });
          writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");

          changes.push({
            path: ".commandcode/settings.json",
            action: settingsExisted ? "updated" : "created",
            kind: "plugin",
          });
        } else {
          changes.push({
            path: ".commandcode/settings.json",
            action: settingsExisted ? "unchanged" : "created",
            kind: "plugin",
          });
        }
        break;
      }
    }
  }

  // Run conflict detection when .commandcode/taste exists and commandcode is in harnesses
  const warnings: string[] = [];
  if (harnesses.includes("commandcode")) {
    const tasteDir = join(projectRoot, ".commandcode", "taste");
    if (existsSync(tasteDir)) {
      warnings.push(...detectCommandCodeTasteConflicts(projectRoot));
    }
  }

  if (options.scripts !== false) {
    changes.push(
      ensurePackageScripts(projectRoot, {
        dryRun,
        force: options.force,
      }),
    );
  }

  if (options.gitHooks !== false) {
    changes.push(...installGitHooks(projectRoot, { dryRun, strict: options.strictHooks }));
    changes.push(ensureGitAttributes(projectRoot, { dryRun }));
  }

  return {
    projectRoot,
    projectName,
    harnesses,
    palaceCommand,
    changes,
    warnings: warnings.length > 0 ? warnings : undefined,
  };
}
