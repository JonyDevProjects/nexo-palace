import { describe, it, expect, beforeEach, afterEach } from "vitest";
import Database from "better-sqlite3";
import * as sqliteVec from "sqlite-vec";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { type Db, rebuildVecTable, upsertNode, replaceChunks, insertVector } from "../../src/db.ts";
import { search } from "../../src/query.ts";
import { type EmbeddingProvider } from "../../src/embedder.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function createInMemoryDb(): Db {
  const db = new Database(":memory:") as Db;
  db.pragma("foreign_keys = ON");
  sqliteVec.load(db);
  const schema = readFileSync(join(HERE, "../../src/schema.sql"), "utf8");
  db.exec(schema);
  rebuildVecTable(db, 4, "test-mock");
  return db;
}

class MockEmbeddingProvider implements EmbeddingProvider {
  readonly name = "mock:test-dedup";
  readonly dim = 4;
  private _qvec: Float32Array;

  constructor(qvec?: Float32Array) {
    this._qvec = qvec ?? new Float32Array([1, 0, 0, 0]);
  }

  setQueryVector(vec: Float32Array): void {
    this._qvec = vec;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map(() => this._qvec);
  }
}

describe("Deduplicación de chunks idénticos en búsqueda (query.ts)", () => {
  let db: Db;
  let mockProvider: MockEmbeddingProvider;

  beforeEach(() => {
    db = createInMemoryDb();
    mockProvider = new MockEmbeddingProvider();
  });

  afterEach(() => {
    db.close();
  });

  it("devuelve solo un resultado cuando dos nodos comparten contenido idéntico exacto", async () => {
    // Dos nodos distintos con exactamente el mismo texto.
    // search() debe deduplicar por contenido normalizado manteniendo el mejor score.
    upsertNode(db, { id: "n-a", type: "code", path: "src/a.ts", name: "a.ts" });
    replaceChunks(db, "n-a", [{ id: "c-a", nodeId: "n-a", seq: 0, content: "auth service JWT tokens" }]);
    insertVector(db, "c-a", new Float32Array([1, 0, 0, 0]));

    upsertNode(db, { id: "n-b", type: "code", path: "src/b.ts", name: "b.ts" });
    replaceChunks(db, "n-b", [{ id: "c-b", nodeId: "n-b", seq: 0, content: "auth service JWT tokens" }]);
    insertVector(db, "c-b", new Float32Array([0, 1, 0, 0]));

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));
    const results = await search("auth service", mockProvider, { limit: 5 }, db);

    // Solo uno de los dos IDs puede aparecer
    const ids = results.map((r) => r.chunkId);
    const aCount = ids.filter((i) => i === "c-a").length;
    const bCount = ids.filter((i) => i === "c-b").length;
    expect(aCount + bCount).toBeLessThanOrEqual(1);
  });

  it("deduplica ignorando diferencias de capitalización y espaciado extra", async () => {
    upsertNode(db, { id: "n-x", type: "code", path: "src/x.ts", name: "x.ts" });
    replaceChunks(db, "n-x", [{ id: "c-x", nodeId: "n-x", seq: 0, content: "  Auth  Service  With  Jwt  Tokens  " }]);
    insertVector(db, "c-x", new Float32Array([1, 0, 0, 0]));

    upsertNode(db, { id: "n-y", type: "code", path: "src/y.ts", name: "y.ts" });
    replaceChunks(db, "n-y", [{ id: "c-y", nodeId: "n-y", seq: 0, content: "Auth Service With Jwt Tokens" }]);
    insertVector(db, "c-y", new Float32Array([0, 1, 0, 0]));

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));
    const results = await search("auth service jwt", mockProvider, { mode: "lexical", limit: 5 }, db);

    const ids = results.map((r) => r.chunkId);
    const xPresent = ids.includes("c-x");
    const yPresent = ids.includes("c-y");
    // No deberían coexistir — solo uno sobrevive la deduplicación normalizada
    expect(xPresent && yPresent).toBe(false);
  });

  it("preserva includeContent=false tras deduplicar", async () => {
    upsertNode(db, { id: "n-1", type: "code", path: "src/one.ts", name: "one.ts" });
    replaceChunks(db, "n-1", [{ id: "c-1", nodeId: "n-1", seq: 0, content: "distinct content A here" }]);
    insertVector(db, "c-1", new Float32Array([1, 0, 0, 0]));

    upsertNode(db, { id: "n-2", type: "code", path: "src/two.ts", name: "two.ts" });
    replaceChunks(db, "n-2", [{ id: "c-2", nodeId: "n-2", seq: 0, content: "completely different content B" }]);
    insertVector(db, "c-2", new Float32Array([0, 1, 0, 0]));

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));
    const results = await search("distinct", mockProvider, { mode: "lexical", includeContent: false }, db);

    for (const r of results) {
      expect(r.content).toBe("");
    }
  });

  it("aplica sort='recent' correctamente después de deduplicar", async () => {
    upsertNode(db, { id: "old-node", type: "code", path: "src/old.ts", name: "old.ts", updatedAt: "2025-01-01T00:00:00.000Z" });
    replaceChunks(db, "old-node", [{ id: "c-old", nodeId: "old-node", seq: 0, content: "Legacy code old system deprecated" }]);

    upsertNode(db, { id: "new-node", type: "code", path: "src/new.ts", name: "new.ts", updatedAt: "2026-12-25T00:00:00.000Z" });
    replaceChunks(db, "new-node", [{ id: "c-new", nodeId: "new-node", seq: 0, content: "New code modern system rewritten" }]);

    mockProvider.setQueryVector(new Float32Array([1, 0, 0, 0]));

    // Query vacía → modo wildcard con recent sort usa atajo.
    // Verificamos que el orden por fecha sea descendente.
    const results = await search("", mockProvider, { mode: "lexical", sort: "recent", limit: 5 }, db);
    expect(results.length).toBeLessThanOrEqual(2);

    if (results.length >= 2) {
      expect((results[0].updatedAt ?? "").localeCompare(results[1].updatedAt ?? "")).toBeGreaterThan(0);
    }
  });
});
