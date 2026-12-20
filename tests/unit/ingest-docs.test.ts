import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initProject } from "../../src/config.ts";
import { closeDb, type Db, openDb } from "../../src/db.ts";
import { OfflineEmbeddingProvider } from "../../src/embedder.ts";
import { ingestDocuments } from "../../src/ingest-docs.ts";

describe("ingest-docs.ts", () => {
  let db: Db;
  let tmpRoot: string;

  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), "nxpl-ingest-docs-"));
    initProject({ root: tmpRoot });
    db = openDb();
  });

  afterEach(() => {
    closeDb();
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("ingesta documentos Markdown, detecta requisitos y salta archivos sin cambios", async () => {
    mkdirSync(join(tmpRoot, "docs"), { recursive: true });
    writeFileSync(
      join(tmpRoot, "docs", "spec.md"),
      [
        "# Especificación",
        "",
        "## US-01: Autenticación de usuarios",
        "El sistema debe permitir iniciar sesión con correo y contraseña.",
        "",
        "## RF-02: Registro de auditoría",
        "Cada inicio de sesión queda registrado en la base de datos.",
      ].join("\n"),
      "utf8",
    );

    const embedder = new OfflineEmbeddingProvider();
    const first = await ingestDocuments(embedder, {
      db,
      allowProviderSwitch: true,
    });

    expect(first.files).toBe(1);
    expect(first.chunks).toBeGreaterThanOrEqual(1);
    expect(first.requirements).toBeGreaterThanOrEqual(2);

    const second = await ingestDocuments(embedder, {
      db,
      allowProviderSwitch: true,
    });

    expect(second.files).toBe(1);
    expect(second.chunks).toBe(first.chunks);
  });

  it("reingesta cuando el contenido del documento cambia", async () => {
    mkdirSync(join(tmpRoot, "docs"), { recursive: true });
    const specPath = join(tmpRoot, "docs", "spec.md");
    writeFileSync(specPath, "# Doc\n\n## US-10: Inicial\nContenido inicial.", "utf8");

    const embedder = new OfflineEmbeddingProvider();
    await ingestDocuments(embedder, {
      db,
      allowProviderSwitch: true,
    });

    writeFileSync(
      specPath,
      "# Doc\n\n## US-10: Inicial\nContenido actualizado.\n\n## US-11: Nuevo\nOtro requisito.",
      "utf8",
    );

    const updated = await ingestDocuments(embedder, {
      db,
      allowProviderSwitch: true,
    });

    expect(updated.files).toBe(1);
    expect(updated.chunks).toBeGreaterThanOrEqual(1);
  });

  it("ingesta reglas multi-harness (.mdc, .cursorrules, CLAUDE.md) como nodos taste", async () => {
    mkdirSync(join(tmpRoot, ".cursor", "rules"), { recursive: true });
    writeFileSync(
      join(tmpRoot, ".cursor", "rules", "style.mdc"),
      "# Reglas Cursor\nUsar TypeScript estricto.",
      "utf8",
    );
    writeFileSync(join(tmpRoot, ".cursorrules"), "# Cursorrules\nNo usar any.", "utf8");
    writeFileSync(join(tmpRoot, "CLAUDE.md"), "# Claude\nConsultar memoria antes de editar.", "utf8");

    // Re-inicializar para autodescubrir tasteDirs recién creados
    initProject({ root: tmpRoot });

    const embedder = new OfflineEmbeddingProvider();
    const res = await ingestDocuments(embedder, {
      db,
      allowProviderSwitch: true,
    });

    expect(res.files).toBe(3);
    const rows = db
      .prepare("SELECT path, type FROM nodes WHERE type = 'taste' ORDER BY path")
      .all() as Array<{ path: string; type: string }>;
    const paths = rows.map((r) => r.path);
    expect(paths).toContain(".cursor/rules/style.mdc");
    expect(paths).toContain(".cursorrules");
    expect(paths).toContain("CLAUDE.md");
  });
});
