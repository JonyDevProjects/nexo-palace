// db.test.ts — Pruebas de formatRelativeAge y indexedAgoSeconds en indexStats
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDb, openDb, rebuildVecTable, upsertNode, formatRelativeAge, indexStats } from "../../src/db.ts";
import { initProject, resetConfig } from "../../src/config.ts";

describe("formatRelativeAge", () => {
  it("devuelve 'justo ahora' cuando seconds es negativo (sin indexar)", () => {
    expect(formatRelativeAge(-1)).toBe("justo ahora");
    expect(formatRelativeAge(-100)).toBe("justo ahora");
  });

  it("devuelve 'justo ahora' cuando seconds < 60", () => {
    expect(formatRelativeAge(0)).toBe("justo ahora");
    expect(formatRelativeAge(59)).toBe("justo ahora");
  });

  it("formatea segundos en minutos correctamente", () => {
    expect(formatRelativeAge(60)).toBe("hace 1 minuto");
    expect(formatRelativeAge(120)).toBe("hace 2 minutos");
    expect(formatRelativeAge(3599)).toBe("hace 59 minutos");
  });

  it("formatea segundos en horas correctamente", () => {
    expect(formatRelativeAge(3600)).toBe("hace 1 hora");
    expect(formatRelativeAge(7200)).toBe("hace 2 horas");
    expect(formatRelativeAge(86399)).toBe("hace 23 horas");
  });

  it("formatea segundos en días correctamente", () => {
    expect(formatRelativeAge(86400)).toBe("hace 1 día");
    expect(formatRelativeAge(172800)).toBe("hace 2 días");
  });

  it("formatea semanas, meses y años", () => {
    expect(formatRelativeAge(604800)).toBe("hace 1 semana");
    expect(formatRelativeAge(1209600)).toBe("hace 2 semanas");
    expect(formatRelativeAge(2592000)).toBe("hace 1 mes");
    expect(formatRelativeAge(5184000)).toBe("hace 2 meses");
    expect(formatRelativeAge(31536000)).toBe("hace 1 año");
    expect(formatRelativeAge(63072000)).toBe("hace 2 años");
  });
});

describe("indexStats includes indexedAgoSeconds", () => {
  const tempDirs: string[] = [];
  const prevRootEnv = process.env.NEXO_PALACE_ROOT;
  const prevCfgEnv = process.env.NEXO_PALACE_CONFIG;

  function makeTempDir(prefix = "nexo-palace-db-"): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    closeDb();
    resetConfig();
    if (prevRootEnv === undefined) delete process.env.NEXO_PALACE_ROOT;
    else process.env.NEXO_PALACE_ROOT = prevRootEnv;
    if (prevCfgEnv === undefined) delete process.env.NEXO_PALACE_CONFIG;
    else process.env.NEXO_PALACE_CONFIG = prevCfgEnv;

    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("indexedAgoSeconds es -1 cuando no hay fecha de indexación", () => {
    const dir = makeTempDir("no-indexed-");
    initProject({ root: dir });
    const db = openDb();

    const stats = indexStats(db);
    expect(stats.indexedAt).toBe(null);
    expect(stats.indexedAgoSeconds).toBe(-1);
  });

  it("indexedAgoSeconds refleja la antigüedad real tras indexar con provider offline", async () => {
    const dir = makeTempDir("indexed-ago-");
    mkdirSync(join(dir, "docs"), { recursive: true });
    writeFileSync(
      join(dir, "docs", "spec.md"),
      "# Spec\n\n## RF-01: Prueba\n\nContenido de prueba.\n",
      "utf8",
    );
    writeFileSync(
      join(dir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "ago-test-proj", docs: ["docs"] }),
      "utf8",
    );

    initProject({ root: dir });
    const db = openDb();

    // No indexamos todavía — debería seguir siendo -1
    let stats = indexStats(db);
    expect(stats.indexedAt).toBe(null);
    expect(stats.indexedAgoSeconds).toBe(-1);

    // Indexamos con proveedor offline
    const { runMap } = await import("../../src/map.ts");
    const res = await runMap({ db, provider: "offline" });
    expect(res.skipped).toBe(false);

    stats = indexStats(db);
    expect(stats.indexedAt).toBeDefined();
    expect(typeof stats.indexedAt).toBe("string");
    expect(stats.indexedAgoSeconds).toBeGreaterThanOrEqual(0);

    // Verificar que formatRelativeAge produce algo legible
    const agoStr = formatRelativeAge(stats.indexedAgoSeconds);
    expect(agoStr.length).toBeGreaterThan(0);
    expect(agoStr).toMatch(/hace|justo/);
  });

  it("indexedAgoSeconds aumenta con el tiempo (coherencia semántica)", () => {
    const dir = makeTempDir("time-coherence-");
    initProject({ root: dir });
    const db = openDb();

    // Forzamos indexedAt al pasado
    db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('indexed_at', ?)").run(
      new Date(Date.now() - 3600_000).toISOString(), // hace 1 hora
    );

    const stats = indexStats(db);
    expect(stats.indexedAgoSeconds).toBeGreaterThan(3000); // ~1h = 3600s minus tolerance
    expect(stats.indexedAgoSeconds).toBeLessThan(7200);   // less than 2h

    const agoStr = formatRelativeAge(stats.indexedAgoSeconds);
    expect(agoStr).toContain("hora");
  });
});
