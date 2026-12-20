import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/config.ts";
import { closeDb, type Db, openDb, upsertNode } from "../../src/db.ts";
import { OfflineEmbeddingProvider } from "../../src/embedder.ts";
import {
  extractCode,
  findCodePaths,
  hashContent,
  isTestPath,
} from "../../src/extract-code.ts";

describe("extract-code.ts", () => {
  let db: Db;
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "nxpl-extract-code-"));
    initProject({ root: tmpRoot });
    db = openDb();
  });

  afterEach(() => {
    closeDb();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("hashContent es determinista y sensible a cambios", () => {
    const h1 = hashContent("const a = 1;");
    const h2 = hashContent("const a = 1;");
    const h3 = hashContent("const a = 2;");
    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
    expect(h1.length).toBeGreaterThan(0);
  });

  it("isTestPath clasifica rutas de test y código de producción", () => {
    expect(isTestPath("tests/unit/foo.test.ts")).toBe(true);
    expect(isTestPath("src/foo.spec.ts")).toBe(true);
    expect(isTestPath("src/__tests__/bar.ts")).toBe(true);
    expect(isTestPath("src/server.ts")).toBe(false);
    expect(isTestPath("docs/readme.md")).toBe(false);
  });

  it("findCodePaths extrae únicamente rutas conocidas presentes en el texto", () => {
    const known = new Set(["src/server.ts", "src/cli.ts", "src/missing.ts"]);
    const text = "Revisar `src/server.ts` y también src/cli.ts; no existe src/other.ts.";
    const found = findCodePaths(text, known);
    expect(found).toContain("src/server.ts");
    expect(found).toContain("src/cli.ts");
    expect(found).not.toContain("src/missing.ts");
    expect(found).not.toContain("src/other.ts");
  });

  it("extractCode indexa símbolos, aristas IMPLEMENTS/TESTS y reutiliza caché por hash", async () => {
    mkdirSync(join(tmpRoot, "src"), { recursive: true });
    mkdirSync(join(tmpRoot, "tests"), { recursive: true });

    upsertNode(db, {
      id: "req:US-01",
      type: "requirement",
      name: "US-01",
      path: "docs/spec.md",
      title: "US-01",
      content: "Requisito US-01",
      hash: "h-req",
    });

    writeFileSync(
      join(tmpRoot, "src", "math.ts"),
      `/** @implements US-01 */\nexport function add(a: number, b: number): number {\n  return a + b;\n}\n`,
      "utf8",
    );
    writeFileSync(
      join(tmpRoot, "tests", "math.test.ts"),
      `import { add } from "../src/math.ts";\nexport function run() { return add(1, 2); }\n`,
      "utf8",
    );

    const embedder = new OfflineEmbeddingProvider();
    const first = await extractCode(embedder, {
      db,
      allowProviderSwitch: true,
    });

    expect(first.files).toBe(2);
    expect(first.symbols).toBeGreaterThanOrEqual(2);

    const nodes = db.prepare("SELECT id, type, path FROM nodes").all() as Array<{
      id: string;
      type: string;
      path: string;
    }>;
    expect(nodes.some((n) => n.path === "src/math.ts" && n.type === "code")).toBe(true);
    expect(nodes.some((n) => n.path === "tests/math.test.ts" && n.type === "test")).toBe(true);

    const edges = db.prepare("SELECT relation FROM edges").all() as Array<{ relation: string }>;
    expect(edges.length).toBeGreaterThanOrEqual(1);

    // Segunda ejecución sin cambios: no debe reindexar símbolos
    const second = await extractCode(embedder, {
      db,
      allowProviderSwitch: true,
    });
    expect(second.files).toBe(2);
    expect(second.symbols).toBe(first.symbols);
  });
});
