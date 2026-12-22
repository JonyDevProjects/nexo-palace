/**
 * Nexo-Palace — configuración del proyecto indexado.
 *
 * El motor no conoce ningún repositorio concreto: todo lo que depende del
 * proyecto (raíz, qué directorios son documentación, dónde está el código, en
 * qué fichero se acumulan las decisiones) llega desde un `nexo-palace.config.json`
 * que el proyecto declara en su raíz.
 *
 * Resolución, de mayor a menor prioridad:
 *   1. `--root <dir>` o `--config <fichero>` en la línea de comandos.
 *   2. `NEXO_PALACE_CONFIG` / `NEXO_PALACE_ROOT` en el entorno.
 *   3. El `nexo-palace.config.json` más cercano por encima del directorio actual.
 *   4. El directorio actual, con los valores por defecto.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

/** Nombre del fichero de configuración del proyecto. */
export const CONFIG_FILENAME = "nexo-palace.config.json";

/** Configuración efectiva de un proyecto. */
export interface PalaceConfig {
  /** Raíz del proyecto indexado. */
  root: string;
  /** Directorios (relativos a la raíz) cuyo Markdown se indexa como documentación. */
  docs: string[];
  /** Directorios (relativos a la raíz) escaneados por el extractor AST. */
  codeDirs: string[];
  /** Extensiones de código indexables en el grafo. */
  codeExtensions: string[];
  /**
   * Directorios documentales cuyo contenido se marca con el tipo de nodo
   * `taste` en lugar de `doc` (convenciones y decisiones del proyecto).
   */
  tasteDirs: string[];
  /**
   * Fichero (relativo a la raíz) donde se acumulan las decisiones registradas.
   * Su directorio se crea si no existe.
   */
  decisionsFile: string;
  /** Ruta de la base de datos SQLite, relativa a la raíz o absoluta. */
  dbPath: string;
  /** Directorios que nunca se recorren durante el indexado. */
  ignoreDirs: string[];
  /**
   * Prefijos de los IDs de trazabilidad que el proyecto usa en su documentación.
   * `["EPC", "US", "ADR"]` reconoce `EPC-01`, `US-101` y `ADR-003`.
   */
  requirementPrefixes: string[];
  /** Nombre del proyecto, usado en las descripciones del servidor MCP. */
  projectName: string;
}

/** Fichero de configuración tal y como lo escribe el usuario. */
interface RawConfig {
  docs?: string[];
  codeDirs?: string[];
  codeExtensions?: string[];
  tasteDirs?: string[];
  decisionsFile?: string;
  dbPath?: string;
  ignoreDirs?: string[];
  requirementPrefixes?: string[];
  projectName?: string;
}

/**
 * Valores por defecto.
 *
 * Son deliberadamente genéricos: cubren un repositorio de código con `src/` y
 * `docs/` sin obligar a declarar nada. Un proyecto con otra estructura (como
 * `app/`, `components/` o `lib/`) lo declara en su fichero de configuración.
 */
const DEFAULT_CONFIG: Omit<PalaceConfig, "root"> = {
  docs: ["."],
  codeDirs: [
    "src",
    "lib",
    "app",
    "apps",
    "packages",
    "modules",
    "addons",
    "crates",
    "cmd",
    "pkg",
    "internal",
    "components",
    "shared",
    "tools",
    "utils",
    "scripts",
    "bin",
    "db",
    "database",
    "tests",
    "test",
    "e2e",
  ],
  codeExtensions: [
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".mjs",
    ".cjs",
    ".mts",
    ".cts",
    ".py",
    ".rs",
    ".go",
    ".html",
    ".css",
    ".scss",
    ".less",
    ".sql",
    ".sh",
    ".bash",
    ".zsh",
  ],
  tasteDirs: [],
  decisionsFile: "docs/decisions.md",
  dbPath: ".nexo-palace/memory.sqlite3",
  ignoreDirs: [
    "node_modules",
    ".git",
    ".next",
    "dist",
    "build",
    "coverage",
    ".turbo",
    ".nexo-palace",
    "test-results",
    "playwright-report",
    ".vercel",
    ".angular",
    ".nx",
    ".tmp-harvest",
  ],
  requirementPrefixes: [
    "RF",
    "RNF",
    "FR",
    "NFR",
    "HU",
    "US",
    "CU",
    "UC",
    "EPC",
    "EPIC",
    "REQ",
    "TASK",
    "TSK",
    "ADR",
    "RFC",
    "SPEC",
    "DES",
    "TC",
    "CP",
    "AC",
    "CA",
    "BUG",
    "FIX",
    "WP",
  ],
  projectName: "",
};

let cached: PalaceConfig | null = null;

/**
 * Busca el `nexo-palace.config.json` más cercano por encima de un directorio.
 *
 * Se para en el primer hallazgo: si un repositorio tiene configuración en su
 * raíz, esa manda sobre la de un repositorio padre.
 */
export function findConfigFile(startDir: string): string | null {
  let dir = resolve(startDir);
  // El bucle termina en la raíz del sistema: `dirname("/")` es `"/"`.
  for (;;) {
    const candidate = join(dir, CONFIG_FILENAME);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Cuando un repositorio aún no tiene `nexo-palace.config.json` y el proceso arranca
 * desde un subdirectorio (como `.agents/plugins/nexo-palace` en Antigravity), localiza
 * la raíz real mediante marcadores ascendentes (`.nexo-palace`, `.agents` o `.git`),
 * deteniéndose antes de `$HOME` o la raíz del sistema.
 */
function findFallbackProjectRoot(startDir: string): string | null {
  const home = resolve(homedir());
  let dir = resolve(startDir);
  let agentsRoot: string | null = null;
  let gitRoot: string | null = null;

  for (;;) {
    const parent = dirname(dir);
    const isRootOrHome = parent === dir || dir === home;
    if (!isRootOrHome) {
      if (existsSync(join(dir, ".nexo-palace", "memory.sqlite3")) || existsSync(join(dir, ".nexo-palace"))) {
        return dir;
      }
      if (!agentsRoot && existsSync(join(dir, ".agents"))) {
        agentsRoot = dir;
      }
      if (!gitRoot && existsSync(join(dir, ".git"))) {
        gitRoot = dir;
      }
    }
    if (parent === dir) break;
    dir = parent;
  }

  return agentsRoot ?? gitRoot;
}

/** Lee y valida un fichero de configuración. */
function readConfigFile(path: string): RawConfig {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("el fichero no contiene un objeto JSON");
    }
    return parsed as RawConfig;
  } catch (err) {
    throw new Error(`No se pudo leer ${CONFIG_FILENAME} en ${path}: ${(err as Error).message}`);
  }
}

/** Normaliza una lista de cadenas: recorta, quita vacíos y deduplica. */
function stringList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return fallback;
  const out = value
    .filter((v): v is string => typeof v === "string")
    .map((v) => v.trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, ""))
    .filter((v) => v.length > 0);
  return out.length > 0 ? [...new Set(out)] : fallback;
}

/** Nombre de la última parte de una ruta. */
function basename(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/**
 * Directorios estándar donde se almacenan decisiones o convenciones.
 * Se comprueba su existencia real y se devuelven los que están presentes.
 */
const DECISION_DIRS = [
  ".commandcode/taste",
  ".cursor/rules",
  "docs/adr",
  "docs/adrs",
  "docs/decisions",
];

const HARNESS_TASTE_FILES = [
  "CLAUDE.md",
  "GEMINI.md",
  "CONTRIBUTING.md",
  "CONTRIBUTING.en.md",
  "CONTRIBUTING.es.md",
  ".cursorrules",
  ".github/copilot-instructions.md",
];

/**
 * Detecta directorios de decisiones/convenciones y archivos de reglas multi-harness
 * existentes en el repositorio.
 */
function detectDecisionDirs(root: string): string[] {
  const dirs = DECISION_DIRS.filter((dir) => {
    const abs = join(root, dir);
    if (!existsSync(abs)) return false;
    try {
      const hasRules = readdirSync(abs).some((f) => {
        const lower = f.toLowerCase();
        return lower.endsWith(".md") || lower.endsWith(".mdc");
      });
      return hasRules;
    } catch {
      return false;
    }
  });

  const files = HARNESS_TASTE_FILES.filter((file) => existsSync(join(root, file)));
  return [...dirs, ...files];
}

/** Indica si `dir` apunta a la raíz del sistema de archivos (p. ej. `/` o `C:\`). */
export function isSystemRoot(dir: string): boolean {
  const abs = resolve(dir);
  return dirname(abs) === abs;
}

/**
 * Indica si `dir` es una raíz insegura o inválida como proyecto implícito
 * (la raíz del sistema o `$HOME` sin configuración explícita de Nexo-Palace).
 */
export function isUnsafeWorkspaceRoot(dir: string): boolean {
  const abs = resolve(dir);
  if (isSystemRoot(abs)) return true;
  if (abs === resolve(homedir())) {
    return !existsSync(join(abs, CONFIG_FILENAME)) && !existsSync(join(abs, ".nexo-palace"));
  }
  return false;
}

/**
 * Detecta directorios de código estándar en la raíz o en subproyectos de primer/segundo nivel
 * (por ejemplo `src`, `apps/frontend/src`, `apps/backend/src`, `packages/core/src` o `tools`).
 * Si no encuentra ninguno, devuelve `["."]` para indexar el código desde la raíz respetando `ignoreDirs`.
 */
function detectCodeDirs(root: string, ignoreDirs: string[]): string[] {
  if (isSystemRoot(root)) return [];

  const found: string[] = [];
  const seen = new Set<string>();

  const add = (dir: string) => {
    if (!seen.has(dir) && existsSync(join(root, dir))) {
      seen.add(dir);
      found.push(dir);
    }
  };

  // 1. Directorios estándar en la raíz (src, lib, app, tools, shared, utils, etc.)
  for (const dir of DEFAULT_CONFIG.codeDirs) {
    if (["apps", "packages", "modules"].includes(dir)) {
      // Contenedores de monorrepos: se exploran sus hijos abajo para mayor granularidad
      continue;
    }
    add(dir);
  }

  // 2. Subproyectos de nivel 1 (ej. viz-app/src) y monorrepos de nivel 2 (ej. apps/frontend/src)
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") || ignoreDirs.includes(entry.name)) continue;

      // Nivel 1: <entry>/<subDir> (ej. backend/src)
      for (const sub of DEFAULT_CONFIG.codeDirs) {
        if (["apps", "packages", "modules"].includes(sub)) continue;
        add(`${entry.name}/${sub}`);
      }

      // Si es un contenedor de monorrepo (apps, packages, modules), explorar nivel 2
      if (["apps", "packages", "modules"].includes(entry.name)) {
        try {
          const subEntries = readdirSync(join(root, entry.name), { withFileTypes: true });
          for (const subEntry of subEntries) {
            if (
              !subEntry.isDirectory() ||
              subEntry.name.startsWith(".") ||
              ignoreDirs.includes(subEntry.name)
            ) {
              continue;
            }
            // Comprobar subdirectorios estándar (ej. apps/frontend/src)
            let matchedSub = false;
            for (const sub of ["src", "lib", "app", "components", "tests", "test", "e2e"]) {
              const candidate = `${entry.name}/${subEntry.name}/${sub}`;
              if (existsSync(join(root, candidate))) {
                add(candidate);
                matchedSub = true;
              }
            }
            // Si la app no tiene 'src/', añadir la carpeta de la app directamente
            if (!matchedSub) {
              add(`${entry.name}/${subEntry.name}`);
            }
          }
        } catch {
          // Ignorar errores de subdirectorio
        }
      }
    }
  } catch {
    // Ignorar errores de lectura de directorio
  }

  // Si no se encontró ningún subdirectorio específico pero existe apps/ o packages/, añadir contenedor
  if (found.length === 0) {
    for (const container of ["apps", "packages", "modules"]) {
      add(container);
    }
  }

  return found.length > 0 ? found : ["."];
}

/** Resuelve la configuración efectiva para una raíz de proyecto. */
function buildConfig(root: string, raw: RawConfig): PalaceConfig {
  const docs = stringList(raw.docs, DEFAULT_CONFIG.docs);
  const ignoreDirs = stringList(raw.ignoreDirs, DEFAULT_CONFIG.ignoreDirs);
  // Direcciones de decisión detectadas + declaradas por el usuario
  const detected = detectDecisionDirs(root);
  const userTaste = stringList(raw.tasteDirs, DEFAULT_CONFIG.tasteDirs);
  // Merge manteniendo orden: user primero, luego detectados no duplicados
  const merged = [...userTaste, ...detected].filter(
    (v) => !userTaste.includes(v),
  );
  const dbPath = (raw.dbPath ?? DEFAULT_CONFIG.dbPath).trim();
  const decisionsFile = (raw.decisionsFile ?? DEFAULT_CONFIG.decisionsFile).trim();

  return {
    root,
    docs,
    codeDirs: Array.isArray(raw.codeDirs)
      ? stringList(raw.codeDirs, DEFAULT_CONFIG.codeDirs)
      : detectCodeDirs(root, ignoreDirs),
    codeExtensions: stringList(raw.codeExtensions, DEFAULT_CONFIG.codeExtensions),
    tasteDirs: merged,
    decisionsFile,
    dbPath: dbPath.startsWith("/") ? dbPath : join(root, dbPath),
    ignoreDirs,
    requirementPrefixes: stringList(raw.requirementPrefixes, DEFAULT_CONFIG.requirementPrefixes),
    projectName: (raw.projectName ?? "").trim() || basename(root),
  };
}

/**
 * Resuelve la configuración del proyecto.
 *
 * Es idempotente: la primera llamada determina la raíz, las siguientes devuelven
 * la misma configuración cacheada. `initProject` fuerza una re-resolución.
 */
export function getConfig(): PalaceConfig {
  if (cached) return cached;
  return initProject();
}

/**
 * Resuelve y fija la configuración del proyecto.
 *
 * @param options.root      Raíz explícita; si se da, se busca el config en ella.
 * @param options.config    Fichero de configuración explícito.
 */
export function initProject(options: { root?: string; config?: string } = {}): PalaceConfig {
  const explicitConfig = options.config ?? process.env.NEXO_PALACE_CONFIG;
  const explicitRoot = options.root ?? process.env.NEXO_PALACE_ROOT;

  let raw: RawConfig = {};
  let root: string;

  if (explicitConfig) {
    const configPath = resolve(explicitConfig);
    if (!existsSync(configPath)) {
      throw new Error(`No existe el fichero de configuración: ${configPath}`);
    }
    raw = readConfigFile(configPath);
    root = explicitRoot ? resolve(explicitRoot) : dirname(configPath);
  } else {
    const startDir = explicitRoot ? resolve(explicitRoot) : process.cwd();
    const found = findConfigFile(startDir);
    if (found) {
      raw = readConfigFile(found);
      root = explicitRoot ? resolve(explicitRoot) : dirname(found);
    } else {
      root = explicitRoot ? resolve(explicitRoot) : (findFallbackProjectRoot(startDir) ?? startDir);
    }
  }

  cached = buildConfig(resolve(root), raw);
  return cached;
}

/** Descarta la configuración cacheada (tests). */
export function resetConfig(): void {
  cached = null;
}

/** Raíz del proyecto indexado. */
export function projectRoot(): string {
  return getConfig().root;
}

/** Ruta absoluta de un camino relativo al proyecto. */
export function projectPath(relPath: string): string {
  return relPath.startsWith("/") ? relPath : join(projectRoot(), relPath);
}

/** Ruta de la base de datos. */
export function dbPath(): string {
  return process.env.PALACE_DB_PATH || getConfig().dbPath;
}

/**
 * Carga el `.env` del proyecto, si existe.
 *
 * A diferencia de `process.loadEnvFile()` (que no pisa lo que ya está
 * exportado en la shell), el `.env` del proyecto **tiene prioridad**: es la
 * configuración explícita del repositorio, y una variable antigua exportada en
 * la shell no debe dejar de usar una clave válida.
 *
 * Formato admitido: `CLAVE=valor`, comillas opcionales, `#` para comentarios
 * y prefijo `export` opcional.
 */
export function loadEnv(): void {
  const envPath = join(projectRoot(), ".env");
  let content: string;
  try {
    content = readFileSync(envPath, "utf8");
  } catch {
    // Sin `.env`: el motor sigue funcionando con las variables del entorno.
    return;
  }

  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;

    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length > 1) ||
      (value.startsWith("'") && value.endsWith("'") && value.length > 1)
    ) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

/**
 * Dimensión por defecto del vector offline (hash-TF-IDF).
 * Si el proveedor de embeddings configurado usa otra dimensión, el motor
 * detecta el cambio en la tabla `meta` y reindexa el corpus vectorial.
 */
export const OFFLINE_EMBEDDING_DIM = 384;

/**
 * Dimensiones conocidas por proveedor, para validar antes de escribir.
 * Si el proveedor no está en esta tabla se usa la dimensión reportada por él.
 */
export const PROVIDER_DIMS: Record<string, number> = {
  "gemini:text-embedding-004": 768,
  "gemini:text-embedding-005": 768,
  "ollama:nomic-embed-text": 768,
  "ollama:bge-m3": 1024,
  "ollama:mxbai-embed-large": 1024,
  "offline:hash-tfidf": OFFLINE_EMBEDDING_DIM,
};

/** Número máximo de fragmentos devueltos por una consulta híbrida. */
export const DEFAULT_QUERY_LIMIT = 8;

/** Presupuesto de tokens por fragmento al trocear Markdown. */
export const CHUNK_TARGET_CHARS = 1400;

/**
 * Longitud mínima de un fragmento para que merece la pena embeberlo.
 *
 * Los fragmentos muy cortos (encabezados, tablas de una línea) aportan poco
 * valor semántico y consumen cuota: el nivel gratuito de Gemini permite 1000
 * peticiones de embedding al día. Los fragmentos cortos siguen siendo
 * recuperables por la vía léxica (FTS5 y coincidencia literal).
 */
export const MIN_EMBED_CHARS = Number(process.env.PALACE_MIN_EMBED_CHARS || 160);

/**
 * Reglas de exclusión para el indexador documental.
 * Se ignoran los bloques de código ejecutable y los mermaid, que no aportan
 * semántica recuperable y sí contaminan el vector.
 */
export const STRIP_CODE_BLOCKS = true;
