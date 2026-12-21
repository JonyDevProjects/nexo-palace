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
      id: "doc:docs/spec.md",
      type: "doc",
      name: "spec.md",
      path: "docs/spec.md",
      status: "active",
      title: "Spec",
    });
    upsertNode(db, {
      id: "req:US-01",
      type: "requirement",
      name: "US-01",
      path: "docs/spec.md",
      status: "active",
      title: "US-01",
    });
    upsertNode(db, {
      id: "code:src/auth.ts",
      type: "code",
      name: "auth.ts",
      path: "src/auth.ts",
      title: "auth.ts",
    });
    upsertEdge(db, {
      sourceId: "code:src/auth.ts",
      targetId: "req:US-01",
      relation: "implements",
      meta: { via: "jsdoc" },
    });
  });

  afterEach(() => {
    db.close();
  });

  it("detecta deriva con mark=false sin persistir eventos ni mutar nodos", () => {
    const res = detectDrift({ paths: ["src/auth.ts"], mark: false }, db);
    expect(res.changedFiles).toEqual(["src/auth.ts"]);
    expect(res.events).toHaveLength(1);
    expect(res.events[0]).toMatchObject({
      requirement: "US-01",
      docPath: "docs/spec.md",
      status: "open",
    });
    expect(res.marked).toEqual([]);

    const rows = db.prepare("SELECT * FROM drift_events").all();
    expect(rows).toHaveLength(0);

    const req = db.prepare("SELECT status FROM nodes WHERE id = 'req:US-01'").get() as {
      status: string;
    };
    const doc = db.prepare("SELECT status FROM nodes WHERE id = 'doc:docs/spec.md'").get() as {
      status: string;
    };
    expect(req.status).toBe("active");
    expect(doc.status).toBe("active");
  });

  it("persiste eventos y marca requisito y documento cuando mark es true", () => {
    const res = detectDrift({ paths: ["src/auth.ts"], mark: true }, db);
    expect(res.events).toHaveLength(1);
    expect(res.marked).toEqual(["US-01"]);

    const rows = db.prepare("SELECT requirement, doc_path, status FROM drift_events").all() as Array<{
      requirement: string;
      doc_path: string | null;
      status: string;
    }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      requirement: "US-01",
      doc_path: "docs/spec.md",
      status: "open",
    });

    const req = db.prepare("SELECT status FROM nodes WHERE id = 'req:US-01'").get() as {
      status: string;
    };
    const doc = db.prepare("SELECT status FROM nodes WHERE id = 'doc:docs/spec.md'").get() as {
      status: string;
    };
    expect(req.status).toBe("NEEDS_REVIEW");
    expect(doc.status).toBe("NEEDS_REVIEW");
  });

  it("ignora archivos que no son código fuente", () => {
    const res = detectDrift({ paths: ["README.md"], mark: true }, db);
    expect(res.changedFiles).toEqual(["README.md"]);
    expect(res.events).toEqual([]);
    expect(res.marked).toEqual([]);
    expect(db.prepare("SELECT * FROM drift_events").all()).toHaveLength(0);
  });
});
