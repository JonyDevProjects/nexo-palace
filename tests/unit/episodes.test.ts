import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initProject, resetConfig } from "../../src/config.ts";
import { closeDb, ensureVecTable, openDb, upsertNode } from "../../src/db.ts";
import { OfflineEmbeddingProvider } from "../../src/embedder.ts";
import {
  deleteMemories,
  exportEpisodes,
  importEpisodes,
  parseDurationMs,
  pruneMemories,
  recordDecision,
} from "../../src/episodes.ts";
import { ingestDocuments } from "../../src/ingest-docs.ts";

describe("episodes: deleteMemories & pruneMemories", () => {
  const tempDirs: string[] = [];

  function setupWorkspace(): string {
    const dir = mkdtempSync(join(tmpdir(), "nexo-palace-episodes-"));
    tempDirs.push(dir);
    mkdirSync(join(dir, "docs"), { recursive: true });
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "keep.ts"), "export const keep = 1;\n", "utf8");
    writeFileSync(join(dir, "src", "temp.ts"), "export const temp = 2;\n", "utf8");
    writeFileSync(
      join(dir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "ep-test", decisionsFile: "docs/decisions.md" }, null, 2),
      "utf8",
    );
    resetConfig();
    initProject({ root: dir });
    return dir;
  }

  afterEach(() => {
    closeDb();
    resetConfig();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parseDurationMs convierte duraciones válidas y rechaza formatos inválidos", () => {
    expect(parseDurationMs("7d")).toBe(7 * 86_400_000);
    expect(parseDurationMs("24h")).toBe(24 * 3_600_000);
    expect(parseDurationMs("2w")).toBe(2 * 604_800_000);
    expect(() => parseDurationMs("abc")).toThrow(/Duración inválida/);
  });

  it("deleteMemories elimina por tag y pathPrefix, y limpia docs/decisions.md", async () => {
    const dir = setupWorkspace();
    const db = openDb(join(dir, ".nexo-palace", "memory.sqlite"));
    const provider = new OfflineEmbeddingProvider();
    ensureVecTable(db, provider.dim, provider.name);

    const d1 = await recordDecision(
      {
        context: "Decisión temporal de migración",
        decision: "Usar adaptador temporal",
        tags: ["slug:aerial-h5u", "stop-1"],
        relatedFiles: ["src/temp.ts"],
      },
      db,
      provider,
    );
    const d2 = await recordDecision(
      {
        context: "Decisión permanente",
        decision: "Mantener contrato estable",
        tags: ["core"],
        relatedFiles: ["src/keep.ts"],
      },
      db,
      provider,
    );

    const dry = deleteMemories({ tags: ["slug:aerial-h5u"], dryRun: true }, db);
    expect(dry.matchedCount).toBe(1);
    expect(dry.deletedCount).toBe(0);
    expect(dry.deletedIds).toEqual([d1.id]);

    const res = deleteMemories(
      { tags: ["slug:aerial-h5u"], pathPrefix: "src/temp" },
      db,
    );
    expect(res.deletedCount).toBe(1);
    expect(res.deletedIds).toEqual([d1.id]);
    expect(res.updatedTasteFile).toBe("docs/decisions.md");

    const remainingEpisodes = db.prepare("SELECT id FROM episodes").all() as Array<{ id: string }>;
    expect(remainingEpisodes.map((e) => e.id)).toEqual([d2.id]);

    const tasteContent = readFileSync(join(dir, "docs", "decisions.md"), "utf8");
    expect(tasteContent).not.toContain(d1.id);
    expect(tasteContent).toContain(d2.id);
  });

  it("pruneMemories poda decisiones antiguas (olderThan) y archivos borrados (missingFiles)", async () => {
    const dir = setupWorkspace();
    const db = openDb(join(dir, ".nexo-palace", "memory.sqlite"));
    const provider = new OfflineEmbeddingProvider();
    ensureVecTable(db, provider.dim, provider.name);

    const oldDec = await recordDecision(
      {
        context: "Contexto antiguo",
        decision: "Decisión vieja",
        tags: ["legacy"],
        relatedFiles: ["src/keep.ts"],
      },
      db,
      provider,
    );
    const freshDec = await recordDecision(
      {
        context: "Contexto reciente",
        decision: "Decisión vinculada a archivo que desaparecerá",
        tags: ["ephemeral"],
        relatedFiles: ["src/temp.ts"],
      },
      db,
      provider,
    );

    // Envejecer manualmente el episodio y nodo antiguo a hace 30 días
    const oldIso = new Date(Date.now() - 30 * 86_400_000).toISOString();
    db.prepare("UPDATE episodes SET created_at = ? WHERE id = ?").run(oldIso, oldDec.id);
    db.prepare("UPDATE nodes SET updated_at = ? WHERE id = ?").run(oldIso, oldDec.id);

    // Añadir un nodo code cuyo archivo se borra de disco
    upsertNode(db, {
      id: "code:src/temp.ts",
      type: "code",
      path: "src/temp.ts",
      name: "temp.ts",
      updatedAt: new Date().toISOString(),
    });
    unlinkSync(join(dir, "src", "temp.ts"));

    const dry = pruneMemories({ olderThan: "14d", missingFiles: true, dryRun: true }, db);
    expect(dry.matchedCount).toBe(3);
    expect(dry.deletedCount).toBe(0);
    expect(dry.reasons[oldDec.id]).toContain("olderThan(14d)");
    expect(dry.reasons[freshDec.id]).toContain("missingFiles");
    expect(dry.reasons["code:src/temp.ts"]).toContain("missingFiles");

    const res = pruneMemories({ olderThan: "14d", missingFiles: true }, db);
    expect(res.deletedCount).toBe(3);
    expect(db.prepare("SELECT COUNT(*) as c FROM episodes").get()).toEqual({ c: 0 });
    expect(db.prepare("SELECT id FROM nodes WHERE id = ?").get("code:src/temp.ts")).toBeUndefined();
  });

  it("ingestDocuments desduplica decisiones usando Episodio ID y purga nodos duplicados previos", async () => {
    const dir = setupWorkspace();
    const db = openDb(join(dir, ".nexo-palace", "memory.sqlite"));
    const provider = new OfflineEmbeddingProvider();
    ensureVecTable(db, provider.dim, provider.name);

    const recorded = await recordDecision(
      {
        context: "Duplicación entre memory_record_decision y memory_map",
        decision: "Extraer Episodio ID en parseAsDecisions para evitar duplicados",
        tags: ["dedup", "4.8"],
        relatedFiles: ["src/keep.ts"],
      },
      db,
      provider,
    );

    // Simular un nodo duplicado heredado de versiones anteriores (`decision:<fecha>:<titulo>`)
    upsertNode(db, {
      id: "decision:2026-11-17:Extraer-Episodio-ID-en-parseAsDecisions-",
      type: "decision",
      path: "docs/decisions.md",
      name: "Extraer Episodio ID en parseAsDecisions para evitar duplicados",
      status: "accepted",
      title: "Extraer Episodio ID en parseAsDecisions para evitar duplicados",
    });

    await ingestDocuments(provider, { db });

    const decisionNodes = db
      .prepare("SELECT id FROM nodes WHERE type = 'decision'")
      .all() as Array<{ id: string }>;
    expect(decisionNodes.map((n) => n.id)).toEqual([recorded.id]);

    // Simular reconstrucción desde cero de la base manteniendo docs/decisions.md
    db.prepare("DELETE FROM episodes").run();
    db.prepare("DELETE FROM nodes WHERE type = 'decision'").run();
    await ingestDocuments(provider, { db });

    const rebuiltNodes = db
      .prepare("SELECT id FROM nodes WHERE type = 'decision'")
      .all() as Array<{ id: string }>;
    expect(rebuiltNodes.map((n) => n.id)).toEqual([recorded.id]);
  });

  it("recordDecision persiste kind y source (por defecto mcp-agent) y etiqueta hallazgos en Markdown", async () => {
    const dir = setupWorkspace();
    const db = openDb(join(dir, ".nexo-palace", "memory.sqlite"));
    const provider = new OfflineEmbeddingProvider();
    ensureVecTable(db, provider.dim, provider.name);

    const finding = await recordDecision(
      {
        context: "Error intermitente de resolución en CI",
        decision: "La causa raíz es falta de extensión .ts en imports relativos",
        kind: "finding",
        tags: ["ci", "esm"],
      },
      db,
      provider,
    );

    expect(finding.kind).toBe("finding");
    expect(finding.source).toBe("mcp-agent");

    const epRow = db
      .prepare("SELECT source FROM episodes WHERE id = ?")
      .get(finding.id) as { source: string };
    expect(epRow.source).toBe("mcp-agent");

    const md = readFileSync(join(dir, "docs", "decisions.md"), "utf8");
    expect(md).toContain("* **Tipo:** `finding`");
    expect(md).toContain("* **Hallazgo:** La causa raíz");
  });

  it("exportEpisodes e importEpisodes realizan round-trip JSONL idempotente", async () => {
    const dir = setupWorkspace();
    const db = openDb(join(dir, ".nexo-palace", "memory.sqlite"));
    const provider = new OfflineEmbeddingProvider();
    ensureVecTable(db, provider.dim, provider.name);

    const rec = await recordDecision(
      {
        context: "Necesitamos compartir memoria episódica vía Git",
        decision: "Exportar episodios en formato JSONL determinista",
        kind: "decision",
        tags: ["t3", "git"],
        relatedFiles: ["src/keep.ts"],
      },
      db,
      provider,
    );

    const out = exportEpisodes({ outPath: "docs/episodes.jsonl" }, db);
    expect(out.exportedCount).toBe(1);
    const jsonl = readFileSync(join(dir, "docs", "episodes.jsonl"), "utf8").trim();
    expect(jsonl).toContain(rec.id);
    expect(jsonl).toContain("nexo-palace.episode.v1");

    // Reimportar sobre la misma BD es idempotente
    const skipRes = await importEpisodes({ inPath: "docs/episodes.jsonl" }, db, provider);
    expect(skipRes.importedCount).toBe(0);
    expect(skipRes.skippedCount).toBe(1);
    expect(skipRes.errors).toEqual([]);

    // Simular clonado con BD vacía (dry-run y real)
    db.prepare("DELETE FROM episodes").run();
    db.prepare("DELETE FROM nodes WHERE type = 'decision'").run();

    const dryRes = await importEpisodes({ inPath: "docs/episodes.jsonl", dryRun: true }, db, provider);
    expect(dryRes.importedCount).toBe(1);
    expect(db.prepare("SELECT COUNT(*) as c FROM episodes").get()).toEqual({ c: 0 });

    const realRes = await importEpisodes({ inPath: "docs/episodes.jsonl" }, db, provider);
    expect(realRes.importedCount).toBe(1);
    expect(realRes.skippedCount).toBe(0);
    expect(realRes.importedIds).toEqual([rec.id]);
    expect(db.prepare("SELECT COUNT(*) as c FROM episodes").get()).toEqual({ c: 1 });
  });
});
