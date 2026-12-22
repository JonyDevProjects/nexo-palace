/**
 * Nexo-Palace Engine — memoria decisional (Fase 3).
 *
 * Una decisión tomada durante el trabajo se guarda en dos sitios:
 *   * en la tabla `episodes` y en el grafo (nodo de tipo `decision`), para que
 *     `memory_trace` la relacione con los archivos que concernée;
 *   * en el fichero de decisiones que declara el proyecto
 *     (`decisionsFile` en `nexo-palace.config.json`), dentro del directorio de
 *     taste que el indexador ya recorre, de modo que la decisión queda también
 *     en el repositorio y es visible para quien lea las convenciones.
 *
 * El texto de la decisión se indexa con embeddings para que `memory_query`
 * la recupere por significado y no solo por coincidencia literal.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getConfig, projectRoot } from "./config.ts";
import { type Db, deleteNode, insertVector, openDb, replaceChunks, upsertEdge, upsertNode } from "./db.ts";
import { type EmbeddingProvider, createEmbeddingProvider } from "./embedder.ts";

/** Tipos de episodio soportados por la memoria persistente. */
export const EPISODE_KINDS = ["decision", "finding", "workaround", "convention"] as const;
export type EpisodeKind = (typeof EPISODE_KINDS)[number];

const KIND_LABELS: Record<EpisodeKind, string> = {
  decision: "Decisión",
  finding: "Hallazgo",
  workaround: "Workaround",
  convention: "Convención",
};

/** Entrada de una decisión o hallazgo. */
export interface DecisionInput {
  /** Situación que originó la decisión o el hallazgo. */
  context: string;
  /** Decisión tomada, causa raíz, workaround o convención acordada. */
  decision: string;
  /** Clasificación del episodio (`decision` por defecto). */
  kind?: EpisodeKind;
  /** Origen del registro (`mcp-agent` por defecto). */
  source?: string;
  /** Etiquetas para la recuperación posterior. */
  tags?: string[];
  /** Archivos o requisitos relacionados. */
  relatedFiles?: string[];
}

/** Decisión o hallazgo registrado. */
export interface RecordedDecision {
  id: string;
  createdAt: string;
  kind: EpisodeKind;
  source: string;
  context: string;
  decision: string;
  tags: string[];
  relatedFiles: string[];
  /** Ruta del fichero de taste donde se dejó constancia. */
  tasteFile: string;
}

/**
 * Fichero de taste donde se acumulan las decisiones.
 * Lo declara el proyecto en `nexo-palace.config.json`.
 */
function tasteDecisionsFile(): string {
  return join(projectRoot(), getConfig().decisionsFile);
}

/**
 * Registra una decisión: la persiste en la base, la enlaza en el grafo con los
 * archivos relacionados y la escribe en el directorio de taste.
 */
export async function recordDecision(
  input: DecisionInput,
  db: Db = openDb(),
  provider?: EmbeddingProvider,
): Promise<RecordedDecision> {
  let ts = Date.now();
  let createdAt = new Date(ts).toISOString();
  let id = `decision:${createdAt.replace(/[:.]/g, "-")}`;
  while (db.prepare("SELECT 1 FROM episodes WHERE id = ?").get(id)) {
    ts += 1;
    createdAt = new Date(ts).toISOString();
    id = `decision:${createdAt.replace(/[:.]/g, "-")}`;
  }
  const tags = input.tags ?? [];
  const relatedFiles = input.relatedFiles ?? [];
  const kind: EpisodeKind = input.kind ?? "decision";
  const source = input.source?.trim() || "mcp-agent";
  const label = KIND_LABELS[kind];

  db.prepare(
    `INSERT INTO episodes (id, created_at, context, decision, tags, source)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(id, createdAt, input.context, input.decision, tags.join(","), source);

  upsertNode(db, {
    id,
    type: "decision",
    path: getConfig().decisionsFile,
    name: input.decision.slice(0, 80),
    status: "accepted",
    title: input.decision.slice(0, 120),
    meta: { context: input.context, kind, source, tags, relatedFiles },
    updatedAt: createdAt,
  });

  // Enlace con los archivos y requisitos relacionados.
  for (const related of relatedFiles) {
    const clean = related.replace(/^\.\//, "");
    const target =
      db.prepare("SELECT id FROM nodes WHERE path = ?").get(clean) as { id: string } | undefined;
    if (!target) continue;
    upsertEdge(db, {
      sourceId: id,
      targetId: target.id,
      relation: "references",
      confidence: 1,
      origin: "extracted",
      meta: { via: "decision" },
    });
  }

  // Fragmento indexable + vector.
  const content = [
    `## ${label} ${createdAt.slice(0, 10)} — ${tags.join(", ") || "general"}`,
    "",
    `**Contexto:** ${input.context}`,
    "",
    `**${label}:** ${input.decision}`,
    relatedFiles.length > 0 ? `\n**Archivos relacionados:** ${relatedFiles.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const chunkId = `chunk:${id}`;
  replaceChunks(db, id, [
    {
      id: chunkId,
      nodeId: id,
      seq: 0,
      content,
      headerPath: `${label} registrada`,
    },
  ]);

  const embedder = provider ?? (await createEmbeddingProvider());
  const [vector] = await embedder.embed([content]);
  if (vector) insertVector(db, chunkId, vector);

  // Constancia en el repositorio.
  const tasteFile = writeTasteDecision(input, createdAt, id, kind, tags, relatedFiles);

  return {
    id,
    createdAt,
    kind,
    source,
    context: input.context,
    decision: input.decision,
    tags,
    relatedFiles,
    tasteFile,
  };
}

/** Escribe la decisión en el fichero de decisiones configurado. */
function writeTasteDecision(
  input: DecisionInput,
  createdAt: string,
  id: string,
  kind: EpisodeKind,
  tags: string[],
  relatedFiles: string[],
): string {
  const relPath = getConfig().decisionsFile;
  const label = KIND_LABELS[kind];
  try {
    mkdirSync(dirname(join(projectRoot(), relPath)), { recursive: true });
    const header = existsHeader() ? "" : HEADER;
    const block = [
      header,
      `### ${createdAt.slice(0, 10)} — ${tags.join(", ") || "general"}`,
      "",
      kind !== "decision" ? `* **Tipo:** \`${kind}\`` : "",
      `* **Contexto:** ${input.context}`,
      `* **${label}:** ${input.decision}`,
      relatedFiles.length > 0 ? `* **Archivos relacionados:** ${relatedFiles.join(", ")}` : "",
      `* **Episodio:** \`${id}\``,
      "",
    ]
      .filter((l) => l !== "")
      .join("\n");
    appendFileSync(tasteDecisionsFile(), `${block}\n`, "utf8");
    return relPath;
  } catch {
    // Si el sistema de archivos no permite escribir, la decisión sigue en la base.
    return "";
  }
}

/** Comprueba si el fichero de decisiones ya tiene cabecera. */
function existsHeader(): boolean {
  try {
    const content = readFileSync(tasteDecisionsFile(), "utf8");
    return content.includes("# Decisiones");
  } catch {
    return false;
  }
}

/** Cabecera del fichero de decisiones. */
const HEADER = `# Decisiones

> Registro de decisiones de arquitectura tomadas durante la ejecución de las skills EGM.
> Este fichero lo mantiene el Nexo-Palace Engine a través de \`memory_record_decision\`.

`;

/** Filtros para eliminar entradas de memoria de forma selectiva. */
export interface DeleteMemoryInput {
  id?: string;
  ids?: string[];
  tag?: string;
  tags?: string[];
  pathPrefix?: string;
  files?: string[];
  dryRun?: boolean;
}

/** Resultado de `deleteMemories`. */
export interface DeleteMemoryResult {
  dryRun: boolean;
  matchedCount: number;
  deletedCount: number;
  deletedIds: string[];
  updatedTasteFile: string | null;
}

/** Opciones para podar memorias obsoletas. */
export interface PruneMemoryInput {
  olderThan?: string;
  missingFiles?: boolean;
  dryRun?: boolean;
}

/** Resultado de `pruneMemories`. */
export interface PruneMemoryResult {
  dryRun: boolean;
  matchedCount: number;
  deletedCount: number;
  deletedIds: string[];
  reasons: Record<string, string[]>;
  updatedTasteFile: string | null;
}

function normalizePathFilter(value: string): string {
  return value.replace(/^\.\//, "");
}

function parseNodeMeta(raw: string | null): { tags?: string[]; relatedFiles?: string[] } {
  if (!raw) return {};
  try {
    return JSON.parse(raw) as { tags?: string[]; relatedFiles?: string[] };
  } catch {
    return {};
  }
}

/** Convierte duraciones como `7d`, `24h`, `30m`, `2w` a milisegundos. */
export function parseDurationMs(duration: string): number {
  const match = duration.trim().match(/^(\d+)\s*(ms|s|m|h|d|w)$/i);
  if (!match) {
    throw new Error(
      `Duración inválida '${duration}'. Usa formatos como '7d', '24h', '30m', '2w'.`,
    );
  }
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60_000,
    h: 3_600_000,
    d: 86_400_000,
    w: 604_800_000,
  };
  return amount * multipliers[unit];
}

/** Elimina de `decisionsFile` los bloques `### ...` asociados a los IDs borrados. */
function removeTasteDecisions(idsToRemove: Set<string>): string | null {
  if (idsToRemove.size === 0) return null;
  const relPath = getConfig().decisionsFile;
  const fullPath = tasteDecisionsFile();
  if (!existsSync(fullPath)) return null;

  let content: string;
  try {
    content = readFileSync(fullPath, "utf8");
  } catch {
    return null;
  }

  const lines = content.split(/\r?\n/);
  const kept: string[] = [];
  let i = 0;
  let changed = false;

  while (i < lines.length) {
    if (lines[i].startsWith("### ")) {
      const blockLines: string[] = [lines[i]];
      i += 1;
      while (i < lines.length && !lines[i].startsWith("### ")) {
        blockLines.push(lines[i]);
        i += 1;
      }
      const blockText = blockLines.join("\n");
      const epMatch = blockText.match(/\*\*Episodio:\*\*\s*`([^`]+)`/);
      if (epMatch && idsToRemove.has(epMatch[1])) {
        changed = true;
        continue;
      }
      kept.push(...blockLines);
    } else {
      kept.push(lines[i]);
      i += 1;
    }
  }

  if (!changed) return null;
  writeFileSync(fullPath, `${kept.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`, "utf8");
  return relPath;
}

function executeDeletion(db: Db, ids: string[]): { deletedCount: number; updatedTasteFile: string | null } {
  const idSet = new Set(ids);
  const delEpisode = db.prepare("DELETE FROM episodes WHERE id = ?");
  for (const id of idSet) {
    deleteNode(db, id);
    delEpisode.run(id);
  }
  const decisionIds = new Set(ids.filter((id) => id.startsWith("decision:")));
  const updatedTasteFile = removeTasteDecisions(decisionIds);
  return { deletedCount: idSet.size, updatedTasteFile };
}

/**
 * Elimina entradas de memoria (decisiones, nodos y sus chunks/vectores/aristas)
 * filtrando por ID, etiquetas o prefijo/lista de rutas.
 */
export function deleteMemories(
  input: DeleteMemoryInput,
  db: Db = openDb(),
): DeleteMemoryResult {
  const idFilters = new Set<string>([
    ...(input.id ? [input.id] : []),
    ...(input.ids ?? []),
  ]);
  const tagFilters = new Set<string>([
    ...(input.tag ? [input.tag] : []),
    ...(input.tags ?? []),
  ]);
  const pathPrefix = input.pathPrefix ? normalizePathFilter(input.pathPrefix) : undefined;
  const fileFilters = new Set<string>((input.files ?? []).map(normalizePathFilter));

  if (idFilters.size === 0 && tagFilters.size === 0 && !pathPrefix && fileFilters.size === 0) {
    throw new Error(
      "Debes especificar al menos un filtro: id, ids, tag, tags, pathPrefix o files.",
    );
  }

  const rows = db
    .prepare("SELECT id, type, path, meta FROM nodes")
    .all() as Array<{ id: string; type: string; path: string | null; meta: string | null }>;
  const episodeRows = db
    .prepare("SELECT id, tags FROM episodes")
    .all() as Array<{ id: string; tags: string | null }>;
  const episodeTagsById = new Map<string, string[]>(
    episodeRows.map((e) => [
      e.id,
      (e.tags ?? "")
        .split(",")
        .map((t) => t.trim())
        .filter(Boolean),
    ]),
  );

  const matchedIds = new Set<string>();
  const allCandidateIds = new Set<string>([
    ...rows.map((r) => r.id),
    ...episodeRows.map((e) => e.id),
  ]);
  const nodeById = new Map(rows.map((r) => [r.id, r]));

  for (const candidateId of allCandidateIds) {
    const node = nodeById.get(candidateId);
    const meta = parseNodeMeta(node?.meta ?? null);

    if (idFilters.size > 0 && !idFilters.has(candidateId)) {
      continue;
    }

    if (tagFilters.size > 0) {
      const nodeTags = new Set<string>([
        ...(meta.tags ?? []),
        ...(episodeTagsById.get(candidateId) ?? []),
      ]);
      const hasTag = [...tagFilters].some((t) => nodeTags.has(t));
      if (!hasTag) continue;
    }

    if (pathPrefix || fileFilters.size > 0) {
      const candidatePaths = [
        ...(node?.path ? [normalizePathFilter(node.path)] : []),
        ...(meta.relatedFiles ?? []).map(normalizePathFilter),
      ];
      const matchesPath = candidatePaths.some((p) => {
        if (pathPrefix && p.startsWith(pathPrefix)) return true;
        if (fileFilters.size > 0 && fileFilters.has(p)) return true;
        return false;
      });
      if (!matchesPath) continue;
    }

    matchedIds.add(candidateId);
  }

  const deletedIds = [...matchedIds].sort();
  const dryRun = input.dryRun ?? false;
  if (dryRun || deletedIds.length === 0) {
    return {
      dryRun,
      matchedCount: deletedIds.length,
      deletedCount: 0,
      deletedIds,
      updatedTasteFile: null,
    };
  }

  const { deletedCount, updatedTasteFile } = executeDeletion(db, deletedIds);
  return {
    dryRun: false,
    matchedCount: deletedIds.length,
    deletedCount,
    deletedIds,
    updatedTasteFile,
  };
}

/**
 * Poda memorias obsoletas por antigüedad (`olderThan`) o por archivos
 * inexistentes en disco (`missingFiles`).
 */
export function pruneMemories(
  input: PruneMemoryInput,
  db: Db = openDb(),
): PruneMemoryResult {
  if (!input.olderThan && !input.missingFiles) {
    throw new Error("Debes especificar al menos una condición: olderThan o missingFiles.");
  }

  const reasons: Record<string, string[]> = {};
  const addReason = (id: string, reason: string): void => {
    if (!reasons[id]) reasons[id] = [];
    if (!reasons[id].includes(reason)) reasons[id].push(reason);
  };

  if (input.olderThan) {
    const ms = parseDurationMs(input.olderThan);
    const cutoffIso = new Date(Date.now() - ms).toISOString();
    const oldEpisodes = db
      .prepare("SELECT id, created_at FROM episodes WHERE created_at < ?")
      .all(cutoffIso) as Array<{ id: string; created_at: string }>;
    for (const ep of oldEpisodes) {
      addReason(ep.id, `olderThan(${input.olderThan})`);
    }
    const oldDecisionNodes = db
      .prepare("SELECT id, updated_at FROM nodes WHERE type = 'decision' AND updated_at IS NOT NULL AND updated_at < ?")
      .all(cutoffIso) as Array<{ id: string; updated_at: string }>;
    for (const node of oldDecisionNodes) {
      addReason(node.id, `olderThan(${input.olderThan})`);
    }
  }

  if (input.missingFiles) {
    const root = projectRoot();
    const fileNodes = db
      .prepare("SELECT id, type, path, meta FROM nodes")
      .all() as Array<{ id: string; type: string; path: string | null; meta: string | null }>;

    for (const node of fileNodes) {
      if (node.type === "decision") {
        const meta = parseNodeMeta(node.meta);
        const related = meta.relatedFiles ?? [];
        if (related.length > 0 && related.every((f) => !existsSync(join(root, normalizePathFilter(f))))) {
          addReason(node.id, "missingFiles");
        }
      } else if (
        (node.type === "code" || node.type === "doc" || node.type === "test" || node.type === "taste") &&
        node.path &&
        !existsSync(join(root, normalizePathFilter(node.path)))
      ) {
        addReason(node.id, "missingFiles");
      }
    }
  }

  const deletedIds = Object.keys(reasons).sort();
  const dryRun = input.dryRun ?? false;
  if (dryRun || deletedIds.length === 0) {
    return {
      dryRun,
      matchedCount: deletedIds.length,
      deletedCount: 0,
      deletedIds,
      reasons,
      updatedTasteFile: null,
    };
  }

  const { deletedCount, updatedTasteFile } = executeDeletion(db, deletedIds);
  return {
    dryRun: false,
    matchedCount: deletedIds.length,
    deletedCount,
    deletedIds,
    reasons,
    updatedTasteFile,
  };
}

// =============================================================================
// Exportación / Importación Git-friendly (T3)
// =============================================================================

export const EPISODE_EXPORT_SCHEMA = "nexo-palace.episode.v1";
export const DEFAULT_EPISODES_EXPORT_FILE = "docs/episodes.jsonl";

/** Registro serializado en formato JSONL para compartir en Git. */
export interface ExportedEpisode {
  schema: string;
  id: string;
  createdAt: string;
  kind: EpisodeKind;
  source: string;
  context: string;
  decision: string;
  tags: string[];
  relatedFiles: string[];
}

export interface ExportEpisodesResult {
  outPath: string;
  exportedCount: number;
  includedDocsCount: number;
}

export interface UnresolvedEpisodeFile {
  id: string;
  path: string;
}

export interface ImportEpisodesResult {
  inPath: string;
  dryRun: boolean;
  totalLines: number;
  importedCount: number;
  skippedCount: number;
  importedIds: string[];
  unresolvedFiles: UnresolvedEpisodeFile[];
  errors: string[];
}

/**
 * Reconcilia aristas `references` para todos los episodios cuyos `relatedFiles`
 * existen ahora en `nodes`. Garantiza que `nxpl map` y `nxpl import` sean
 * conmutativos incluso si se importó antes de mapear código nuevo.
 */
export function reconcileEpisodeEdges(db: Db = openDb()): number {
  const rows = db
    .prepare(
      `SELECT e.id, n.meta AS node_meta
       FROM episodes e
       JOIN nodes n ON n.id = e.id`,
    )
    .all() as Array<{ id: string; node_meta: string | null }>;

  let linked = 0;
  for (const row of rows) {
    const meta = parseNodeMeta(row.node_meta);
    const relatedFiles = Array.isArray(meta.relatedFiles) ? meta.relatedFiles : [];
    for (const related of relatedFiles) {
      if (typeof related !== "string" || !related.trim()) continue;
      const clean = related.replace(/^\.\//, "");
      const target = db.prepare("SELECT id FROM nodes WHERE path = ?").get(clean) as
        | { id: string }
        | undefined;
      if (!target) continue;
      upsertEdge(db, {
        sourceId: row.id,
        targetId: target.id,
        relation: "references",
        confidence: 1,
        origin: "extracted",
        meta: { via: "decision" },
      });
      linked++;
    }
  }
  return linked;
}

/** Extrae el texto completo de un chunk de decisión reconstruido desde Markdown. */
function extractFullDecisionText(chunkContent: string | null | undefined): string | null {
  if (!chunkContent) return null;
  const match = /\*\*(?:Decisi[oó]n|Hallazgo|Workaround|Convenci[oó]n):\*\*\s*(.+)/.exec(
    chunkContent,
  );
  return match?.[1]?.trim() || null;
}

/**
 * Exporta los episodios registrados en la tabla `episodes` a un archivo JSONL
 * determinista (ordenado por `created_at ASC, id ASC`) versionable en Git.
 * Con `includeDocs: true`, también incluye decisiones históricas que solo viven
 * en `nodes` (reconstruidas desde `docs/decisions.md` sin fila en `episodes`).
 */
export function exportEpisodes(
  options: { outPath?: string; includeDocs?: boolean } = {},
  db: Db = openDb(),
): ExportEpisodesResult {
  const root = projectRoot();
  const relOrAbs = options.outPath?.trim() || DEFAULT_EPISODES_EXPORT_FILE;
  const fullPath = relOrAbs.startsWith("/") ? relOrAbs : join(root, relOrAbs);

  const rows = db
    .prepare(
      `SELECT e.id, e.created_at, e.context, e.decision, e.tags, e.source, n.meta AS node_meta
       FROM episodes e
       LEFT JOIN nodes n ON n.id = e.id
       ORDER BY e.created_at ASC, e.id ASC`,
    )
    .all() as Array<{
    id: string;
    created_at: string;
    context: string;
    decision: string;
    tags: string | null;
    source: string | null;
    node_meta: string | null;
  }>;

  const records: ExportedEpisode[] = [];
  const seenIds = new Set<string>();

  for (const row of rows) {
    seenIds.add(row.id);
    let kind: EpisodeKind = "decision";
    let relatedFiles: string[] = [];
    let metaTags: string[] | undefined;

    if (row.node_meta) {
      try {
        const meta = JSON.parse(row.node_meta) as {
          kind?: string;
          relatedFiles?: string[];
          tags?: string[];
        };
        if (meta.kind && (EPISODE_KINDS as readonly string[]).includes(meta.kind)) {
          kind = meta.kind as EpisodeKind;
        }
        if (Array.isArray(meta.relatedFiles)) {
          relatedFiles = meta.relatedFiles.filter((f): f is string => typeof f === "string");
        }
        if (Array.isArray(meta.tags)) {
          metaTags = meta.tags.filter((t): t is string => typeof t === "string");
        }
      } catch {
        // Ignorar meta malformado y usar valores de la tabla episodes.
      }
    }

    const tags =
      metaTags ??
      (row.tags
        ? row.tags
            .split(",")
            .map((t) => t.trim())
            .filter(Boolean)
        : []);

    records.push({
      schema: EPISODE_EXPORT_SCHEMA,
      id: row.id,
      createdAt: row.created_at,
      kind,
      source: row.source?.trim() || "mcp-agent",
      context: row.context,
      decision: row.decision,
      tags,
      relatedFiles,
    });
  }

  let includedDocsCount = 0;
  if (options.includeDocs) {
    const docNodes = db
      .prepare(
        `SELECT n.id, n.title, n.name, n.updated_at, n.meta, c.content AS chunk_content
         FROM nodes n
         LEFT JOIN chunks c ON c.node_id = n.id AND c.seq = 0
         WHERE n.type = 'decision'
         ORDER BY COALESCE(n.updated_at, '') ASC, n.id ASC`,
      )
      .all() as Array<{
      id: string;
      title: string | null;
      name: string;
      updated_at: string | null;
      meta: string | null;
      chunk_content: string | null;
    }>;

    for (const node of docNodes) {
      if (seenIds.has(node.id)) continue;
      seenIds.add(node.id);

      let kind: EpisodeKind = "decision";
      let context = "";
      let tags: string[] = [];
      let relatedFiles: string[] = [];

      if (node.meta) {
        try {
          const meta = JSON.parse(node.meta) as {
            kind?: string;
            context?: string;
            tags?: string[];
            relatedFiles?: string[];
          };
          if (meta.kind && (EPISODE_KINDS as readonly string[]).includes(meta.kind)) {
            kind = meta.kind as EpisodeKind;
          }
          if (typeof meta.context === "string") context = meta.context;
          if (Array.isArray(meta.tags)) {
            tags = meta.tags.filter((t): t is string => typeof t === "string");
          }
          if (Array.isArray(meta.relatedFiles)) {
            relatedFiles = meta.relatedFiles.filter((f): f is string => typeof f === "string");
          }
        } catch {
          // Ignorar meta malformado.
        }
      }

      const fullDecision =
        extractFullDecisionText(node.chunk_content) ?? node.title ?? node.name;
      const createdAt = node.updated_at ?? new Date().toISOString();

      records.push({
        schema: EPISODE_EXPORT_SCHEMA,
        id: node.id,
        createdAt,
        kind,
        source: "docs-backfill",
        context,
        decision: fullDecision,
        tags,
        relatedFiles,
      });
      includedDocsCount++;
    }
  }

  records.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  );
  const lines = records.map((record) => JSON.stringify(record));

  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");

  return {
    outPath: relOrAbs,
    exportedCount: lines.length,
    includedDocsCount,
  };
}

/**
 * Importa episodios desde un archivo JSONL generado por `exportEpisodes`.
 * Operación idempotente: omite cualquier `id` que ya exista en `episodes`.
 */
export async function importEpisodes(
  options: { inPath?: string; dryRun?: boolean } = {},
  db: Db = openDb(),
  provider?: EmbeddingProvider,
): Promise<ImportEpisodesResult> {
  const root = projectRoot();
  const relOrAbs = options.inPath?.trim() || DEFAULT_EPISODES_EXPORT_FILE;
  const fullPath = relOrAbs.startsWith("/") ? relOrAbs : join(root, relOrAbs);
  const dryRun = options.dryRun ?? false;

  if (!existsSync(fullPath)) {
    throw new Error(`No se encontró el archivo de episodios en '${fullPath}'.`);
  }

  const raw = readFileSync(fullPath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const errors: string[] = [];
  const importedIds: string[] = [];
  const unresolvedFiles: UnresolvedEpisodeFile[] = [];
  let skippedCount = 0;

  let embedder: EmbeddingProvider | undefined = provider;

  for (let i = 0; i < lines.length; i++) {
    let parsed: Partial<ExportedEpisode>;
    try {
      parsed = JSON.parse(lines[i]) as Partial<ExportedEpisode>;
    } catch (err) {
      errors.push(`Línea ${i + 1}: JSON inválido (${(err as Error).message})`);
      continue;
    }

    if (!parsed.id || !parsed.createdAt || !parsed.context || !parsed.decision) {
      errors.push(`Línea ${i + 1}: faltan campos obligatorios (id, createdAt, context, decision).`);
      continue;
    }

    const exists = db.prepare("SELECT 1 FROM episodes WHERE id = ?").get(parsed.id);
    if (exists) {
      skippedCount++;
      continue;
    }

    const kind: EpisodeKind =
      parsed.kind && (EPISODE_KINDS as readonly string[]).includes(parsed.kind)
        ? parsed.kind
        : "decision";
    const source = parsed.source?.trim() || "import";
    const tags = Array.isArray(parsed.tags)
      ? parsed.tags.filter((t): t is string => typeof t === "string")
      : [];
    const relatedFiles = Array.isArray(parsed.relatedFiles)
      ? parsed.relatedFiles.filter((f): f is string => typeof f === "string")
      : [];
    const label = KIND_LABELS[kind];

    if (dryRun) {
      importedIds.push(parsed.id);
      continue;
    }

    db.prepare(
      `INSERT INTO episodes (id, created_at, context, decision, tags, source)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(parsed.id, parsed.createdAt, parsed.context, parsed.decision, tags.join(","), source);

    upsertNode(db, {
      id: parsed.id,
      type: "decision",
      path: getConfig().decisionsFile,
      name: parsed.decision.slice(0, 80),
      status: "accepted",
      title: parsed.decision.slice(0, 120),
      meta: { context: parsed.context, kind, source, tags, relatedFiles },
      updatedAt: parsed.createdAt,
    });

    for (const related of relatedFiles) {
      const clean = related.replace(/^\.\//, "");
      const target = db.prepare("SELECT id FROM nodes WHERE path = ?").get(clean) as
        | { id: string }
        | undefined;
      if (!target) {
        unresolvedFiles.push({ id: parsed.id, path: clean });
        continue;
      }
      upsertEdge(db, {
        sourceId: parsed.id,
        targetId: target.id,
        relation: "references",
        confidence: 1,
        origin: "extracted",
        meta: { via: "decision" },
      });
    }

    const content = [
      `## ${label} ${parsed.createdAt.slice(0, 10)} — ${tags.join(", ") || "general"}`,
      "",
      `**Contexto:** ${parsed.context}`,
      "",
      `**${label}:** ${parsed.decision}`,
      relatedFiles.length > 0 ? `\n**Archivos relacionados:** ${relatedFiles.join(", ")}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const chunkId = `chunk:${parsed.id}`;
    replaceChunks(db, parsed.id, [
      {
        id: chunkId,
        nodeId: parsed.id,
        seq: 0,
        content,
        headerPath: `${label} registrada`,
      },
    ]);

    if (!embedder) embedder = await createEmbeddingProvider();
    const [vector] = await embedder.embed([content]);
    if (vector) insertVector(db, chunkId, vector);

    importedIds.push(parsed.id);
  }

  return {
    inPath: relOrAbs,
    dryRun,
    totalLines: lines.length,
    importedCount: importedIds.length,
    skippedCount,
    importedIds,
    unresolvedFiles,
    errors,
  };
}
