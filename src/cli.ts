#!/usr/bin/env node
/**
 * Nexo-Palace — CLI.
 *
 * Uso:
 *   nexo-palace index [--provider litert|gemini|ollama|offline] [--model <modelo>] [--best-effort]
 *   nexo-palace query "<texto>" [--scope doc|code|test|taste|requirement|decision|all] [--limit N] [--sort relevance|recent] [--no-content]
 *   nexo-palace trace "<ruta o símbolo>" [--depth N]
 *   nexo-palace path "<desde>" "<hacia>" [--max-hops N]
 *   nexo-palace drift [--base <ref>] [--dry-run] [--strict]
 *   nexo-palace decide --context <texto> --decision <texto> [--tags a,b] [--files x,y]
 *   nexo-palace stats
 *   nexo-palace serve
 *   nexo-palace init-agent [--harness <all|antigravity|cursor|claude|copilot>] [--dry-run]
 *
 * Opciones globales (antes o después del subcomando):
 *   --root <dir>      Raíz del proyecto a indexar.
 *   --config <file>   Fichero `nexo-palace.config.json` explícito.
 *
 * El mismo motor se expone como servidor MCP en `server.ts`.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { closeDb, computeIndexStaleness, formatRelativeAge, indexProvider, indexStats, openDb, projectRuntimeStatus } from "./db.ts";
import { getConfig, initProject, loadEnv, OFFLINE_EMBEDDING_DIM } from "./config.ts";
import {
  describeProvider,
  OfflineEmbeddingProvider,
  providerFromId,
  type EmbeddingProvider,
} from "./embedder.ts";
import { detectDrift } from "./drift.ts";
import {
  DEFAULT_EPISODES_EXPORT_FILE,
  deleteMemories,
  EPISODE_KINDS,
  type EpisodeKind,
  exportEpisodes,
  importEpisodes,
  pruneMemories,
  recordDecision,
} from "./episodes.ts";
import { runMap } from "./map.ts";
import { search } from "./query.ts";
import { findPath, traceEntity } from "./trace.ts";
import { startServer } from "./server.ts";
import { ProgressBar } from "./tui.ts";
import { PACKAGE_VERSION } from "./version.ts";

/** Opciones analizadas de la línea de comandos. */
interface CliOptions {
  positional: string[];
  flags: Record<string, string | boolean>;
}

/** Divide los argumentos en posicionales y banderas. */
function parseArgs(argv: string[]): CliOptions {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const key = arg.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

/**
 * Proveedor para las consultas: el mismo con el que se indexó.
 *
 * Si ese proveedor ya no está disponible (cuota agotada, Ollama apagado), la
 * capa vectorial queda desactivada —sus vectores no serían comparables— y la
 * búsqueda sigue siendo léxica.
 */
function queryProvider(db: ReturnType<typeof openDb>): EmbeddingProvider {
  const index = indexProvider(db);
  const fromIndex = providerFromId(index.id, index.dim);
  if (fromIndex) return fromIndex;

  process.stderr.write(
    "[nexo-palace] El índice no tiene capa vectorial o su proveedor no está disponible: " +
      "la búsqueda será solo léxica.\n",
  );
  return new OfflineEmbeddingProvider(index.dim ?? OFFLINE_EMBEDDING_DIM);
}

/** Imprime el uso del CLI. */
function usage(): void {
  process.stdout.write(
    [
      "Nexo-Palace — El Arquitecto del Sueño: memoria de proyecto para agentes",
      "",
      "Comandos:",
      "  map | index [--provider <litert|gemini|ollama|offline>] [--model <modelo>] [--best-effort]",
      "                                                                       El Arquitecto cartografía el repositorio y teje el grafo",
      "  query <texto> [--scope <scope>] [--limit <n>] [--path <prefijo>] [--sort relevance|recent] [--no-content]  Consulta híbrida",
      "  trace <entidad> [--depth <n>]                                      Traza el grafo de un archivo o símbolo (depth=1 por defecto)",
      "  path <desde> <hacia> [--max-hops <n>]                              Camino más corto entre dos entidades",
      "  drift [--base <ref>] [--dry-run] [--strict]                         Detecta deriva entre código y requisitos",
      "  decide --context <texto> --decision <texto> [--kind decision|finding|workaround|convention] [--tags a,b] [--files x,y]",
      "                                                                       Registra una decisión o hallazgo en la memoria",
      "  sync-session [--force]                                               Sincroniza el índice si está desactualizado y reporta estado/decisiones/deriva",
      "  delete [--id <id>] [--tag <tag>] [--tags a,b] [--path <prefijo>] [--files x,y] [--dry-run]",
      "                                                                       Elimina memorias o decisiones selectivamente",
      "  prune [--older-than <duración>] [--missing-files] [--dry-run]        Poda memorias antiguas o con archivos inexistentes",
      "  export [--out <file>] [--include-docs]                              Exporta episodios a JSONL versionable en Git (docs/episodes.jsonl)",
      "  import [--in <file>] [--dry-run]                                    Importa episodios desde JSONL de forma idempotente",
      "  stats                                                               Estado del índice",
      "  bench [--mode quick|full] [--root <dir>] [--out <dir>]              Benchmark genérico agnóstico al proyecto",
      "  serve                                                               Servidor MCP por stdio",
      "  init-agent | init-rules [--harness <lista|all|commandcode>] [--no-scripts] [--no-hooks] [--mcp] [--dry-run]",
      "                                                                       Genera reglas de agente, scripts npm y Git hooks",
      "  setup                                                               Asistente de instalación y configuración",
      "",
      "Opciones globales:",
      "  --root <dir>      Raíz del proyecto a indexar",
      "  --config <file>   Fichero nexo-palace.config.json explícito",
      "  --version, -v     Muestra la versión del paquete",
      "",
    ].join("\n"),
  );
}

/** Parsea `--harness` en una lista validada de harnesses. */
async function parseHarnessFlag(
  raw: string | boolean | undefined,
): Promise<Array<"antigravity" | "cursor" | "claude" | "copilot" | "commandcode"> | undefined> {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const { HARNESS_IDS } = await import("./agent-integration.ts");
  const aliases: Record<string, (typeof HARNESS_IDS)[number]> = {
    agy: "antigravity",
    gemini: "antigravity",
    antigravity: "antigravity",
    cursor: "cursor",
    claude: "claude",
    "claude-code": "claude",
    copilot: "copilot",
    vscode: "copilot",
    commandcode: "commandcode",
  };
  const parts = raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (parts.includes("all")) return [...HARNESS_IDS];
  const resolved = parts.map((p) => {
    const mapped = aliases[p];
    if (!mapped) {
      throw new Error(`Harness desconocido '${p}'. Opciones válidas: all, ${HARNESS_IDS.join(", ")}`);
    }
    return mapped;
  });
  return [...new Set(resolved)];
}

/** Ejecuta el comando solicitado. */
async function main(): Promise<number> {
  if (process.argv.includes("--version") || process.argv.includes("-v")) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }
  const { positional, flags } = parseArgs(process.argv.slice(2));
  const command = positional[0];
  const explicitRoot = typeof flags.root === "string" ? flags.root : undefined;
  const explicitConfig = typeof flags.config === "string" ? flags.config : undefined;

  // La raíz del proyecto se resuelve antes que nada: de ella dependen el
  // `.env`, la base de datos y las rutas que se indexan.
  initProject({
    root: explicitRoot,
    config: explicitConfig,
  });
  loadEnv();

  if (!command || command === "help" || flags.help) {
    usage();
    return 0;
  }

  if (command === "setup") {
    const { main: runSetup } = await import("./installer.ts");
    await runSetup();
    return 0;
  }

  if (command === "init-agent" || command === "init-rules") {
    const { initAgentIntegration } = await import("./agent-integration.ts");
    const harnesses = await parseHarnessFlag(flags.harness);
    const root = getConfig().root;
    const dryRun = flags["dry-run"] === true;

    const report = initAgentIntegration(root, {
      harnesses,
      scripts: flags["no-scripts"] !== true,
      gitHooks: flags["no-hooks"] !== true,
      agentHooks: flags["no-agent-hooks"] !== true,
      strictHooks: flags["strict-hooks"] === true,
      force: flags.force === true,
      dryRun,
    });

    if (flags.mcp === true && !dryRun) {
      const { autoRegisterMcpClients, printMcpRegistrationReport } = await import("./installer.ts");
      const mcpReport = autoRegisterMcpClients(root);
      printMcpRegistrationReport(mcpReport);
    }

    process.stdout.write(
      [
        dryRun
          ? `[nexo-palace] Simulación (dry-run) de integración para ${report.projectName} (${report.projectRoot}):`
          : `✔ Integración de agentes configurada para ${report.projectName} (${report.projectRoot})`,
        `Harnesses: ${report.harnesses.join(", ")}`,
        `Comando base: ${report.palaceCommand}`,
        "Cambios:",
        ...report.changes.map(
          (c) => `  - [${c.action}] ${c.path}${c.reason ? ` — ${c.reason}` : ""}`,
        ),
        ...(report.warnings && report.warnings.length > 0
          ? ["", "⚠ Advertencias de conflicto:", ...report.warnings.map((w) => `  - ${w}`)]
          : []),
        "",
      ].join("\n"),
    );
    return 0;
  }

  if (command === "serve") {
    const server = await startServer({
      root: explicitRoot,
      config: explicitConfig,
    });
    // Mantener vivo el proceso hasta que stdin se cierre o el servidor MCP termine.
    await new Promise<void>((resolve) => {
      const done = (): void => resolve();
      process.stdin.once("end", done);
      process.stdin.once("close", done);
      const prevOnClose = server.server.onclose;
      server.server.onclose = () => {
        prevOnClose?.();
        done();
      };
    });
    return 0;
  }

  const db = openDb();

  switch (command) {
    case "map":
    case "index": {
      const docBar = new ProgressBar(1, "Cartografiando documentos");
      const codeBar = new ProgressBar(1, "Parseando AST y dependencias");
      let docStarted = false;
      let codeStarted = false;

      const result = await runMap({
        db,
        provider: typeof flags.provider === "string" ? flags.provider : undefined,
        model: typeof flags.model === "string" ? flags.model : undefined,
        bestEffort: flags["best-effort"] === true,
        onDocProgress: (current, _total, file) => {
          if (!docStarted) {
            docStarted = true;
            process.stderr.write(`\n\x1b[1m\x1b[36m[arquitecto]\x1b[0m Cartografiando documentos...\n`);
          }
          docBar.update(current, file);
        },
        onCodeProgress: (current, _total, file) => {
          if (!codeStarted) {
            codeStarted = true;
            process.stderr.write(`\n\x1b[1m\x1b[36m[arquitecto]\x1b[0m Analizando código y tejiendo grafo de trazabilidad...\n`);
          }
          codeBar.update(current, file);
        },
      });

      if (result.skipped) {
        process.stderr.write(`[nexo-palace] Cartografía omitida (--best-effort): ${result.reason}\n`);
        return 0;
      }

      const docs = result.docs!;
      const code = result.code!;
      const stats = result.stats;
      if (docStarted) {
        docBar.finish(`Documentos cartografiados: ${docs.documents} (${docs.files} ficheros, ${docs.chunks} fragmentos)`);
      }
      if (codeStarted) {
        codeBar.finish(`Código analizado: ${code.files} ficheros, ${code.symbols} símbolos, ${code.tests} tests`);
      }

      process.stdout.write(
        "\n" +
          [
            `\x1b[1m\x1b[32m✔ Cartografía completada con éxito\x1b[0m`,
            `Proyecto: ${result.projectName} (${result.root})`,
            `Proveedor: ${result.provider ? describeProvider(result.provider) : "n/a"}`,
            `Requisitos detectados: ${docs.requirements}`,
            `Aristas del grafo: ${code.edges}`,
            `Vectores en memoria: ${stats.vectors} (dim ${stats.dim}, proveedor ${stats.provider})`,
            docs.skippedShort > 0
              ? `Fragmentos sin embedding por ser breves: ${docs.skippedShort}`
              : "",
            docs.errors.length > 0 ? `Errores: ${docs.errors.length}` : "",
            ...docs.errors.map((e) => `  - ${e}`),
          ]
            .filter(Boolean)
            .join("\n") +
          "\n\n",
      );
      return 0;
    }

    case "query": {
      const text = positional.slice(1).join(" ");
      if (!text) {
        process.stderr.write("Error: falta el texto de la consulta.\n");
        return 1;
      }
      const provider = queryProvider(db);
      const includeContent = flags["no-content"] !== true && flags["include-content"] !== "false";
      const sort = flags.sort === "recent" ? "recent" : "relevance";
      const results = await search(
        text,
        provider,
        {
          scope: typeof flags.scope === "string" ? flags.scope : "all",
          limit: typeof flags.limit === "string" ? Number(flags.limit) : 8,
          pathPrefix: typeof flags.path === "string" ? flags.path : undefined,
          sort,
          includeContent,
        },
        db,
      );

      if (results.length === 0) {
        process.stdout.write("Sin resultados.\n");
        return 0;
      }

      for (const r of results) {
        const dateStr = r.updatedAt ? r.updatedAt.slice(0, 10) : "";
        const lines = [
          "",
          `=== ${r.path ?? r.nodeId} ${r.headerPath ? `[${r.headerPath}]` : ""}`,
          `    tipo=${r.nodeType} score=${r.score} lexico=${r.lexicalRank ?? "-"} vector=${r.vectorRank ?? "-"}${dateStr ? ` fecha=${dateStr}` : ""}${r.literal ? " literal" : ""}${r.requirementIds.length > 0 ? ` requisitos=${r.requirementIds.join(",")}` : ""}`,
        ];
        if (!includeContent && r.title) {
          lines.push(`    titulo=${r.title}`);
        }
        if (includeContent && r.content) {
          lines.push("", r.content);
        }
        process.stdout.write(lines.join("\n"));
      }
      process.stdout.write("\n");
      return 0;
    }

    case "trace": {
      const entity = positional.slice(1).join(" ");
      if (!entity) {
        process.stderr.write("Error: falta la entidad a trazar.\n");
        return 1;
      }
      const trace = traceEntity(entity, typeof flags.depth === "string" ? Number(flags.depth) : 1, db);
      process.stdout.write(`${JSON.stringify(trace, null, 2)}\n`);
      return 0;
    }

    case "path": {
      const from = positional[1];
      const to = positional[2];
      if (!from || !to) {
        process.stderr.write("Error: `path` requiere dos entidades: nexo-palace path <desde> <hacia>\n");
        return 1;
      }
      const rawHops = flags["max-hops"] ?? flags.hops;
      const maxHops = typeof rawHops === "string" ? Number(rawHops) : 6;
      const result = findPath(from, to, maxHops, db);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    case "drift": {
      const result = detectDrift(
        {
          baseRef: typeof flags.base === "string" ? flags.base : undefined,
          mark: flags["dry-run"] !== true,
        },
        db,
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      if (flags.strict === true && result.events.length > 0) {
        return 1;
      }
      return 0;
    }

    case "decide": {
      const context = typeof flags.context === "string" ? flags.context : "";
      const decision = typeof flags.decision === "string" ? flags.decision : "";
      if (!context || !decision) {
        process.stderr.write("Error: `decide` requiere --context y --decision.\n");
        return 1;
      }
      const tags =
        typeof flags.tags === "string" ? flags.tags.split(",").map((t) => t.trim()).filter(Boolean) : [];
      const relatedFiles =
        typeof flags.files === "string"
          ? flags.files.split(",").map((f) => f.trim()).filter(Boolean)
          : [];

      const rawKind = typeof flags.kind === "string" ? flags.kind.trim().toLowerCase() : "decision";
      if (!EPISODE_KINDS.includes(rawKind as EpisodeKind)) {
        process.stderr.write(
          `Error: --kind inválido '${rawKind}'. Opciones válidas: ${EPISODE_KINDS.join(", ")}.\n`,
        );
        return 1;
      }
      const kind = rawKind as EpisodeKind;
      const source = typeof flags.source === "string" ? flags.source : "cli";

      const provider = queryProvider(db);
      const episode = await recordDecision(
        { context, decision, kind, source, tags, relatedFiles },
        db,
        provider,
      );
      process.stdout.write(`${JSON.stringify(episode, null, 2)}\n`);
      return 0;
    }

    case "sync-session": {
      const root = getConfig().root;
      const beforeStats = indexStats(db);
      const staleness = computeIndexStaleness(root, beforeStats.indexedAt);
      const shouldMap = flags.force === true || staleness.isStale;
      let mapped = false;
      let mapSkipped = false;

      if (shouldMap) {
        const res = await runMap({ db, bestEffort: true });
        mapped = !res.skipped;
        mapSkipped = res.skipped;
      }

      let episodesSync: {
        importedCount: number;
        skippedCount: number;
        unresolvedFiles: number;
        errors: string[];
      } | null = null;
      const episodesPath = join(root, DEFAULT_EPISODES_EXPORT_FILE);
      if (existsSync(episodesPath)) {
        const imp = await importEpisodes(
          { inPath: DEFAULT_EPISODES_EXPORT_FILE },
          db,
          queryProvider(db),
        );
        episodesSync = {
          importedCount: imp.importedCount,
          skippedCount: imp.skippedCount,
          unresolvedFiles: imp.unresolvedFiles.length,
          errors: imp.errors,
        };
      }

      const afterStats = mapped || (episodesSync?.importedCount ?? 0) > 0 ? indexStats(db) : beforeStats;
      const drift = detectDrift({ mark: false }, db);
      process.stdout.write(
        `${JSON.stringify(
          {
            projectRoot: root,
            stalenessBefore: staleness,
            mapped,
            mapSkipped,
            episodesSync,
            recentDecisions: afterStats.recentDecisions,
            driftEvents: drift.events.length,
            indexedAt: afterStats.indexedAt,
          },
          null,
          2,
        )}\n`,
      );
      return 0;
    }

    case "delete": {
      const splitCsv = (val: string | boolean | undefined): string[] | undefined =>
        typeof val === "string"
          ? val
              .split(",")
              .map((v) => v.trim())
              .filter(Boolean)
          : undefined;
      const result = deleteMemories(
        {
          id: typeof flags.id === "string" ? flags.id : undefined,
          ids: splitCsv(flags.ids),
          tag: typeof flags.tag === "string" ? flags.tag : undefined,
          tags: splitCsv(flags.tags),
          pathPrefix: typeof flags.path === "string" ? flags.path : undefined,
          files: splitCsv(flags.files),
          dryRun: flags["dry-run"] === true,
        },
        db,
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    case "prune": {
      const result = pruneMemories(
        {
          olderThan: typeof flags["older-than"] === "string" ? flags["older-than"] : undefined,
          missingFiles: flags["missing-files"] === true,
          dryRun: flags["dry-run"] === true,
        },
        db,
      );
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    case "export": {
      const outPath = typeof flags.out === "string" ? flags.out : positional[1];
      const includeDocs = flags["include-docs"] === true;
      const result = exportEpisodes({ outPath, includeDocs }, db);
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    case "import": {
      const inPath = typeof flags.in === "string" ? flags.in : positional[1];
      const dryRun = flags["dry-run"] === true;
      const result = await importEpisodes({ inPath, dryRun }, db, dryRun ? undefined : queryProvider(db));
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
      return result.errors.length > 0 ? 1 : 0;
    }

    case "stats": {
      const root = getConfig().root;
      const stats = indexStats(db);
      const runtime = projectRuntimeStatus(root);
      const staleness = computeIndexStaleness(root, stats.indexedAt);
      const warning =
        stats.nodes === 0
          ? "El índice del proyecto está vacío (0 nodos). Ejecuta memory_map o `nxpl map` para cartografiar el repositorio."
          : staleness.isStale
            ? `Índice posiblemente desactualizado: ${staleness.reasons.join("; ")}. Ejecuta memory_map or \`nxpl map\`.`
            : null;

      const payload = { ...stats, ...runtime, staleness, ...(warning ? { warning } : {}) };

      if (flags.pretty === true || flags["human"] === true) {
        // Compact aligned summary (human-readable operational view)
        const lines: string[] = [];
        lines.push("\x1b[1mNexo-Palace — Estado del índice\x1b[0m");
        if (runtime.version) lines.push(`Versión:       ${runtime.version}`);
        lines.push(`Nodos:         ${stats.nodes}`);
        lines.push(`Aristas:       ${stats.edges}`);
        lines.push(`Fragmentos:    ${stats.chunks}`);
        lines.push(`Vectores:      ${stats.vectors} (${stats.dim ?? "?"}dim, ${stats.provider ?? "n/a"})`);

        if (runtime.git?.branch) {
          const branchInfo = `${runtime.git.branch}${runtime.git.dirty ? " ✗" : ""}`;
          lines.push(`Rama Git:      ${branchInfo}`);
        }

        if (stats.indexedAt) {
          const dateStr = stats.indexedAt.slice(0, 10);
          const ago = formatRelativeAge(stats.indexedAgoSeconds);
          lines.push(`Indexado:      ${dateStr} (${ago})`);
        } else {
          lines.push("Indexado:      sin indexar");
        }

        // byType as comma-separated
        if (stats.byType.length > 0) {
          const typeSummary = stats.byType.map((t) => `${t.type}=${t.count}`).join(", ");
          lines.push(`Por tipo:      ${typeSummary}`);
        }

        // requirementsByStatus
        if (Object.keys(stats.requirementsByStatus).length > 0) {
          const reqSummary = Object.entries(stats.requirementsByStatus)
            .map(([status, count]) => `${status}=${count}`)
            .join(", ");
          lines.push(`Requisitos:    ${reqSummary}`);
        }

        // staleness warnings
        if (staleness.isStale) {
          for (const reason of staleness.reasons) {
            lines.push(`\x1b[33m⚠ Advertencia: ${reason}\x1b[0m`);
          }
        } else if (warning) {
          lines.push(`\x1b[33m⚠ ${warning}\x1b[0m`);
        }

        process.stdout.write(lines.join("\n") + "\n");
      } else {
        process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
      }
      return 0;
    }

    case "bench": {
      const { runBenchCLI } = await import("./benchmark-harness.ts");
      process.exit(await runBenchCLI());
    }

    default:
      process.stderr.write(`Comando desconocido: ${command}\n\n`);
      usage();
      return 1;
  }
}

main()
  .then((code) => {
    closeDb();
    process.exit(code);
  })
  .catch((err) => {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    closeDb();
    process.exit(1);
  });
