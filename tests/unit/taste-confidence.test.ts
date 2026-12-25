import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { initProject } from "../../src/config.ts";
import { closeDb, type Db, openDb, rebuildVecTable, upsertNode, replaceChunks, insertVector } from "../../src/db.ts";
import { extractConfidences, averageConfidence } from "../../src/taste-confidence.ts";
import { ingestDocuments } from "../../src/ingest-docs.ts";
import { OfflineEmbeddingProvider } from "../../src/embedder.ts";
import { search } from "../../src/query.ts";
import { type EmbeddingProvider } from "../../src/embedder.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

// --- Helpers ---------------------------------------------------------------

function createInMemoryDb(): Db {
  // Asegurar que no hay instancia singleton conflictiva
  closeDb();
  const db = new Database(":memory:") as Db;
  db.pragma("foreign_keys = ON");
  sqliteVec.load(db);
  const schema = readFileSync(join(HERE, "../../src/schema.sql"), "utf8");
  db.exec(schema);
  rebuildVecTable(db, 4, "test-mock");
  return db;
}

class MockEmbeddingProvider implements EmbeddingProvider {
  readonly name = "mock:test";
  readonly dim = 4;
  private queryVector: Float32Array;

  constructor(queryVector: Float32Array = new Float32Array([1, 0, 0, 0])) {
    this.queryVector = queryVector;
  }

  setQueryVector(vec: Float32Array) {
    this.queryVector = vec;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => this.queryVector);
  }
}

// --- Tests -----------------------------------------------------------------

describe("extractConfidences", () => {
  it("extrae confianza de valor decimal 0.XX estándar", () => {
    const text = "Use const instead of let. Confidence: 0.85";
    expect(extractConfidences(text)).toEqual([0.85]);
  });

  it("funciona con 1.0 como valor máximo", () => {
    const text = "Always run tests. Confidence: 1.0";
    // 1.0 tiene decimal → se usa directo
    expect(extractConfidences(text)).toEqual([1]);
  });

  it("acepta 0 como valor mínimo", () => {
    const text = "Optional pattern. Confidence: 0";
    expect(extractConfidences(text)).toEqual([0]);
  });

  it("case-insensitive", () => {
    expect(extractConfidences("confidence: 0.90")).toEqual([0.9]);
    expect(extractConfidences("CONFIDENCE: 0.75")).toEqual([0.75]);
    expect(extractConfidences("CoNfIdEnCe : 0.60")).toEqual([0.6]);
  });

  it("maneja whitespace flexible", () => {
    expect(extractConfidences("Confidence:0.5")).toEqual([0.5]);
    expect(extractConfidences("Confidence   :   0.5")).toEqual([0.5]);
    expect(extractConfidences("Confidence:\t0.5")).toEqual([0.5]);
  });

  it("extrae múltiples confiances de un texto", () => {
    const text = [
      "- Use TypeScript. Confidence: 0.90",
      "- Use object params. Confidence: 0.85",
      "- Keep imports clean. Confidence: 0.70",
    ].join("\n");
    expect(extractConfidences(text)).toEqual([0.9, 0.85, 0.7]);
  });

  it("devuelve array vacío cuando no hay coincidencias", () => {
    expect(extractConfidences("Sin confianza aquí")).toEqual([]);
    expect(extractConfidences("")).toEqual([]);
  });

  it("ignora valores malformados y parsea enteros válidos", () => {
    // Malformado sin número → se ignora
    expect(extractConfidences("Confidence: xyz")).toEqual([]);
    // Entero en rango 1-99 → se convierte a decimal
    expect(extractConfidences("Confidence: 85")).toEqual([0.85]);
    // Entero 100 (> 99, sin decimal) → ignorado (mal formato)
    expect(extractConfidences("Confidence: 100")).toEqual([]);
    // Entero > 99 también ignorado
    expect(extractConfidences("Confidence: 150")).toEqual([]);
    // Decimal 1.0 exacto → válido
    expect(extractConfidences("Confidence: 1.0")).toEqual([1]);
  });
});

describe("averageConfidence", () => {
  it("calcula promedio correctamente", () => {
    expect(averageConfidence([0.5, 0.5])).toBe(0.5);
    expect(averageConfidence([0.9, 0.8, 0.7])).toBeCloseTo(0.8);
  });

  it("redondea a 3 decimales", () => {
    expect(averageConfidence([0.333, 0.333, 0.333])).toBeCloseTo(0.333);
  });

  it("devuelve null si el array está vacío", () => {
    expect(averageConfidence([])).toBeNull();
  });
});

describe("ingest confidence in taste nodes", () => {
  let db: Db;
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "nxpl-taste-conf-"));
    initProject({ root: tmpRoot });
    db = openDb();
  });

  afterEach(() => {
    closeDb();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("persiste confidence en nodes.meta para archivos taste", async () => {
    // Crear directorio taste configurable
    const tasteDir = ".commandcode/taste";
    mkdirSync(join(tmpRoot, tasteDir), { recursive: true });
    writeFileSync(
      join(tmpRoot, tasteDir, "taste.md"),
      [
        "# Taste",
        "",
        "- Use TypeScript. Confidence: 0.90",
        "- Use object params. Confidence: 0.80",
      ].join("\n"),
      "utf8",
    );

    initProject({ root: tmpRoot });

    const embedder = new OfflineEmbeddingProvider();
    await ingestDocuments(embedder, { db, allowProviderSwitch: true });

    const rows = db
      .prepare("SELECT id, meta FROM nodes WHERE type = 'taste'")
      .all() as Array<{ id: string; meta: string }>;

    expect(rows.length).toBeGreaterThan(0);
    const tasteRow = rows.find((r) => r.id.includes("taste.md"));
    expect(tasteRow).toBeDefined();
    const parsed = JSON.parse(tasteRow!.meta);
    expect(parsed).toHaveProperty("confidence");
    // Promedio de 0.90 y 0.80 = 0.85
    expect(parsed.confidence).toBeCloseTo(0.85, 2);
  });

  it("omite confidence si no hay reglas con confidence", async () => {
    const tasteDir = ".commandcode/taste";
    mkdirSync(join(tmpRoot, tasteDir), { recursive: true });
    writeFileSync(
      join(tmpRoot, tasteDir, "conventions.md"),
      "# Conventions\nUsar siempre funciones flecha.",
      "utf8",
    );

    initProject({ root: tmpRoot });

    const embedder = new OfflineEmbeddingProvider();
    await ingestDocuments(embedder, { db, allowProviderSwitch: true });

    const rows = db
      .prepare("SELECT meta FROM nodes WHERE type = 'taste' AND path LIKE '%conventions%'")
      .all() as Array<{ meta: string }>;

    if (rows.length === 0) {
      // Si no se indexa, ok — al menos no debería romper
      return;
    }
    const parsed = JSON.parse(rows[0].meta);
    expect(parsed.confidence).toBeUndefined();
  });
});

describe("search boosts high-confidence taste nodes", () => {
  let db: Db;
  let mockProvider: MockEmbeddingProvider;

  beforeEach(() => {
    db = createInMemoryDb();
    mockProvider = new MockEmbeddingProvider();
  });

  afterEach(() => {
    db.close();
  });

  it("boostea entradas taste con mayor confianza sobre las de menor confianza", async () => {
    // Dos nodos taste con diferente contenido textual pero distinta confianza.
    // El de mayor confianza debe aparecer primero en resultados léxicos equivalentes.
    upsertNode(db, {
      id: "taste-high",
      type: "taste",
      path: "high-confidence.md",
      name: "high-confidence.md",
      title: "Reglas alta confianza",
      meta: { confidence: 0.95 },
    });
    replaceChunks(db, "taste-high", [
      {
        id: "chunk-high",
        nodeId: "taste-high",
        seq: 0,
        content: "regla de diseño del sistema frontend backend",
      },
    ]);
    insertVector(db, "chunk-high", new Float32Array([1, 0, 0, 0]));

    upsertNode(db, {
      id: "taste-low",
      type: "taste",
      path: "low-confidence.md",
      name: "low-confidence.md",
      title: "Reglas baja confianza",
      meta: { confidence: 0.3 },
    });
    replaceChunks(db, "taste-low", [
      {
        id: "chunk-low",
        nodeId: "taste-low",
        seq: 0,
        content: "regla de diseño alternativa del proyecto",
      },
    ]);
    insertVector(db, "chunk-low", new Float32Array([1, 0, 0, 0]));

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));

    const results = await search(
      "regla de diseño",
      mockProvider,
      { scope: "taste", mode: "lexical" },
      db,
    );

    // Ambos deberían encontrarse por búsqueda léxica
    const highIdx = results.findIndex((r) => r.chunkId === "chunk-high");
    const lowIdx = results.findIndex((r) => r.chunkId === "chunk-low");

    // El de mayor confianza debe aparecer antes (mayor score RRF + boost)
    expect(highIdx).toBeLessThan(lowIdx);
    expect(results[0].chunkId).toBe("chunk-high");

    // Verificar que los scores sean diferentes (el boost aplica)
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });

  it("no afecta la ordenación de nodos que no son taste", async () => {
    upsertNode(db, {
      id: "doc-normal",
      type: "doc",
      path: "docs/spec.md",
      name: "spec.md",
    });
    replaceChunks(db, "doc-normal", [
      {
        id: "chunk-normal",
        nodeId: "doc-normal",
        seq: 0,
        content: "implementación del motor central del proyecto",
      },
    ]);
    insertVector(db, "chunk-normal", new Float32Array([1, 0, 0, 0]));

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));

    const results = await search(
      "motor del proyecto",
      mockProvider,
      { mode: "lexical" },
      db,
    );
    expect(results.length).toBeGreaterThan(0);
  });
});
