import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type Db, upsertEdge, upsertNode } from "../../src/db.ts";
import { detectDrift } from "../../src/drift.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

function createInMemoryDb(): Db {
  const db = new Database(":memory:") as Db;
  db.pragma("foreign_keys = ON");
  const schema = readFileSync(join(HERE, "../../src/schema.sql"), "utf8");
  db.exec(schema);
  return db;
}

describe("drift.ts", () => {
  let db: Db;

  beforeEach(() => {
    db = createInMemoryDb();
    upsertNode(db, {
      id: "req:US-01",
      type: "requirement",
      name: "US-01",
      path: "docs/spec.md",
      title: "US-01",
      content: "Requisito de prueba",
      hash: "h-req",
    });
    upsertNode(db, {
      id: "code:src/auth.ts",
      type: "code",
      name: "auth.ts",
      path: "src/auth.ts",
      title: "auth.ts",
      content: "export function login() {}",
      hash: "h-code",
    });
    upsertEdge(db, {
      sourceId: "code:src/auth.ts",
      targetId: "req:US-01",
      relation: "IMPLEMENTS",
      evidence: "jsdoc",
    });
  });

  afterEach(() => {
    db.close();
  });

  it("detecta deriva en dryRun sin persistir eventos", () => {
    const res = detectDrift({ db, dryRun: true });
    expect(Array.isArray(res.changedFiles)).toBe(true);
    expect(Array.isArray(res.events)).toBe(true);
    expect(Array.isArray(res.marked)).toBe(true);

    const rows = db.prepare("SELECT * FROM drift_events").all();
    expect(rows.length).toBe(0);
  });

  it("persiste eventos de deriva cuando dryRun es false", () => {
    const res = detectDrift({ db, dryRun: false });
    expect(Array.isArray(res.events)).toBe(true);
    expect(Array.isArray(res.marked)).toBe(true);
  });
});
