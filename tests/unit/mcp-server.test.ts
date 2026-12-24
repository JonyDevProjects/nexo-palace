import { describe, it, expect, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ListRootsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { initProject, resetConfig } from "../../src/config.ts";
import { closeDb, openDb, rebuildVecTable, upsertEdge, upsertNode } from "../../src/db.ts";
import { detectDrift } from "../../src/drift.ts";
import { runMap } from "../../src/map.ts";
import { pickWorkspaceRoot, resolveRootFromUri, startServer } from "../../src/server.ts";

describe("MCP server dynamic roots, map & drift safeguards", () => {
  const tempDirs: string[] = [];
  const prevRootEnv = process.env.NEXO_PALACE_ROOT;
  const prevCfgEnv = process.env.NEXO_PALACE_CONFIG;
  const prevGeminiKey = process.env.GEMINI_API_KEY;

  function makeTempDir(prefix = "nexo-palace-srv-"): string {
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
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;

    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("resolveRootFromUri convierte URIs file:// existentes y rechaza inválidas o inexistentes", () => {
    const dir = makeTempDir();
    expect(resolveRootFromUri(pathToFileURL(dir).href)).toBe(dir);
    expect(resolveRootFromUri(pathToFileURL(join(dir, "nope")).href)).toBeNull();
    expect(resolveRootFromUri("https://example.com/repo")).toBeNull();
  });

  it("pickWorkspaceRoot prioriza la raíz con nexo-palace.config.json", () => {
    const plain = makeTempDir("plain-");
    const configured = makeTempDir("configured-");
    writeFileSync(
      join(configured, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "configured-proj" }),
      "utf8",
    );

    const chosen = pickWorkspaceRoot([
      { uri: pathToFileURL(plain).href },
      { uri: pathToFileURL(configured).href },
    ]);
    expect(chosen).toBe(configured);
  });

  it("runMap con bestEffort=true preserva vectores existentes cuando falta el proveedor original", async () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "README.md"), "# Test\n\n## RF-01\n\nRequisito de prueba.\n", "utf8");
    delete process.env.GEMINI_API_KEY;

    initProject({ root: dir });
    const db = openDb();
    rebuildVecTable(db, 768, "gemini:text-embedding-004");

    const res = await runMap({ db, bestEffort: true });
    expect(res.skipped).toBe(true);
    expect(res.reason).toContain("gemini:text-embedding-004");
    expect(res.stats.provider).toBe("gemini:text-embedding-004");
    expect(res.stats.dim).toBe(768);
  });

  it("detectDrift con mark=false (dry-run) no inserta filas en drift_events ni altera el estado", () => {
    const dir = makeTempDir();
    initProject({ root: dir });
    const db = openDb();

    upsertNode(db, {
      id: "req:RF-01",
      type: "requirement",
      path: "docs/spec.md",
      name: "RF-01",
      status: "active",
      title: "RF-01",
    });
    upsertNode(db, {
      id: "code:src/app.ts",
      type: "code",
      path: "src/app.ts",
      name: "app.ts",
    });
    upsertEdge(db, {
      sourceId: "code:src/app.ts",
      targetId: "req:RF-01",
      relation: "implements",
    });

    const dry = detectDrift({ paths: ["src/app.ts"], mark: false }, db);
    expect(dry.events).toHaveLength(1);
    expect(dry.marked).toEqual([]);

    const rowCount = (db.prepare("SELECT count(*) AS c FROM drift_events").get() as { c: number }).c;
    expect(rowCount).toBe(0);
    const reqNode = db.prepare("SELECT status FROM nodes WHERE id = 'req:RF-01'").get() as {
      status: string;
    };
    expect(reqNode.status).toBe("active");
  });

  it("el servidor MCP re-vincula dinámicamente el proyecto usando MCP roots/list", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const projectA = makeTempDir("proj-a-");
    const projectB = makeTempDir("proj-b-");
    mkdirSync(join(projectB, "docs"), { recursive: true });
    writeFileSync(
      join(projectB, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "nexo-menu", docs: ["docs"] }),
      "utf8",
    );
    writeFileSync(
      join(projectB, "docs", "carta.md"),
      "# Carta Digital\n\n## EPC-99: Menú público con alérgenos\n\nSoporta filtrado por alérgenos.\n",
      "utf8",
    );

    // Arrancamos en projectA (cwd/root inicial distinto), pero el cliente MCP reporta projectB en roots/list
    const prevCwd = process.cwd();
    process.chdir(projectA);

    try {
      const server = await startServer({ connectTransport: false });
      const client = new Client(
        { name: "test-roots-client", version: "0.1.0" },
        { capabilities: { roots: { listChanged: true } } },
      );

      let currentRoot = projectB;
      client.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: [{ uri: pathToFileURL(currentRoot).href, name: "active-workspace" }],
      }));

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const statusRes = await client.callTool({ name: "memory_status", arguments: {} });
      const statusText = (statusRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
      const status = JSON.parse(statusText) as { projectName: string; projectRoot: string };
      expect(status.projectName).toBe("nexo-menu");
      expect(status.projectRoot).toBe(projectB);

      // Ahora el cliente puede mapear projectB y consultar sobre él sin reiniciar el servidor
      const mapRes = await client.callTool({
        name: "memory_map",
        arguments: { provider: "offline" },
      });
      const mapPayload = JSON.parse(
        (mapRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "",
      ) as { skipped: boolean; projectName: string; docs: { requirements: number } };
      expect(mapPayload.skipped).toBe(false);
      expect(mapPayload.projectName).toBe("nexo-menu");
      expect(mapPayload.docs.requirements).toBeGreaterThan(0);

      const queryRes = await client.callTool({
        name: "memory_query",
        arguments: { query: "alérgenos", limit: 3 },
      });
      const queryPayload = JSON.parse(
        (queryRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "",
      ) as { project: string; count: number };
      expect(queryPayload.project).toBe("nexo-menu");
      expect(queryPayload.count).toBeGreaterThan(0);

      await client.close();
      await server.close();
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("expone y ejecuta la herramienta MCP memory_path", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const projectDir = makeTempDir("proj-path-");
    writeFileSync(
      join(projectDir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "path-test-proj" }),
      "utf8",
    );

    initProject({ root: projectDir });
    const db = openDb();
    upsertNode(db, {
      id: "code:src/entry.ts",
      type: "code",
      path: "src/entry.ts",
      name: "entry.ts",
    });
    upsertNode(db, {
      id: "code:src/service.ts",
      type: "code",
      path: "src/service.ts",
      name: "service.ts",
    });
    upsertNode(db, {
      id: "req:RF-99",
      type: "requirement",
      path: "docs/rf.md",
      name: "RF-99",
    });
    upsertEdge(db, {
      sourceId: "code:src/entry.ts",
      targetId: "code:src/service.ts",
      relation: "depends_on",
      meta: { via: "import" },
    });
    upsertEdge(db, {
      sourceId: "code:src/service.ts",
      targetId: "req:RF-99",
      relation: "implements",
      meta: { via: "annotation" },
    });

    const server = await startServer({ root: projectDir, connectTransport: false });
    const client = new Client(
      { name: "test-path-client", version: "0.1.0" },
      { capabilities: {} },
    );

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const tools = await client.listTools();
    const toolNames = tools.tools.map((t) => t.name);
    expect(toolNames).toContain("memory_path");

    const pathRes = await client.callTool({
      name: "memory_path",
      arguments: { from: "src/entry.ts", to: "RF-99" },
    });
    const pathText = (pathRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    const pathPayload = JSON.parse(pathText) as {
      found: boolean;
      hops: number;
      nodes: Array<{ name: string }>;
      explanation: string;
    };

    expect(pathPayload.found).toBe(true);
    expect(pathPayload.hops).toBe(2);
    expect(pathPayload.nodes.map((n) => n.name)).toEqual(["entry.ts", "service.ts", "RF-99"]);
    expect(pathPayload.explanation).toContain("entry.ts");
    expect(pathPayload.explanation).toContain("RF-99");

    await client.close();
    await server.close();
  });

  it("arranca desde la raíz del sistema ('/') sin crear /.nexo-palace y re-vincula vía MCP roots/list", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const projectDir = makeTempDir("proj-from-root-");
    writeFileSync(
      join(projectDir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "agy-workspace" }),
      "utf8",
    );
    writeFileSync(join(projectDir, "README.md"), "# Workspace\n\n## RF-10\n\nSoporte raíces.\n", "utf8");

    const sysRoot = process.platform === "win32" ? "C:\\" : "/";
    const prevCwd = process.cwd();
    process.chdir(sysRoot);

    try {
      const server = await startServer({ connectTransport: false });
      const client = new Client(
        { name: "test-agy-root-client", version: "0.1.0" },
        { capabilities: { roots: { listChanged: true } } },
      );

      client.setRequestHandler(ListRootsRequestSchema, async () => ({
        roots: [{ uri: pathToFileURL(projectDir).href, name: "workspace" }],
      }));

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const statusRes = await client.callTool({ name: "memory_status", arguments: {} });
      const statusText = (statusRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
      const status = JSON.parse(statusText) as { projectName: string; projectRoot: string };
      expect(status.projectName).toBe("agy-workspace");
      expect(status.projectRoot).toBe(projectDir);

      await client.close();
      await server.close();
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("desde '/' sin roots/list devuelve warning en memory_status y error controlado en herramientas de índice", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const sysRoot = process.platform === "win32" ? "C:\\" : "/";
    const prevCwd = process.cwd();
    process.chdir(sysRoot);

    try {
      const server = await startServer({ connectTransport: false });
      const client = new Client(
        { name: "test-no-roots-client", version: "0.1.0" },
        { capabilities: {} },
      );

      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

      const statusRes = await client.callTool({ name: "memory_status", arguments: {} });
      const statusText = (statusRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
      const status = JSON.parse(statusText) as { nodes: number; warning?: string };
      expect(status.nodes).toBe(0);
      expect(status.warning).toContain("no es un repositorio de proyecto válido");

      const queryRes = await client.callTool({
        name: "memory_query",
        arguments: { query: "algo" },
      });
      expect(queryRes.isError).toBe(true);
      const queryText = (queryRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
      expect(queryText).toContain("roots/list");

      await client.close();
      await server.close();
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("memory_status devuelve indexedAgoSeconds coherente con indexedAt", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const projectDir = makeTempDir("proj-indexed-ago-");
    mkdirSync(join(projectDir, "docs"), { recursive: true });
    writeFileSync(
      join(projectDir, "package.json"),
      JSON.stringify({ name: "ago-proj", version: "0.9.0" }, null, 2),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "ago-proj", docs: ["docs"] }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "docs", "spec.md"),
      "# Spec\n\n## RF-01: Indexed ago\n\nPrueba.\n",
      "utf8",
    );

    initProject({ root: projectDir });
    const db = openDb();

    const server = await startServer({ root: projectDir, connectTransport: false });
    const client = new Client({ name: "test-indexed-ago-client", version: "0.1.0" }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    // Antes de indexar, indexedAgoSeconds debe ser -1
    const statusBefore = JSON.parse(
      (await client.callTool({ name: "memory_map", arguments: { provider: "offline" } }))
        .content.find((c: any) => c.type === "text")?.text ?? "{}",
    ) as { skipped: boolean };
    expect(statusBefore.skipped).toBe(false);

    // Tras indexar, obtener status y verificar indexedAgoSeconds
    const statusRes = await client.callTool({ name: "memory_status", arguments: {} });
    const statusText = (statusRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "";
    const status = JSON.parse(statusText) as {
      indexedAt: string | null;
      indexedAgoSeconds: number;
    };
    expect(status.indexedAt).toBeDefined();
    expect(typeof status.indexedAt).toBe("string");
    expect(status.indexedAgoSeconds).toBeGreaterThanOrEqual(0);

    await client.close();
    await server.close();
  });

  it("memory_status enriquece con versión, requisitos por estado y últimas 3 decisiones, y memory_query soporta sort y includeContent=false", async () => {
    delete process.env.NEXO_PALACE_ROOT;
    delete process.env.NEXO_PALACE_CONFIG;

    const projectDir = makeTempDir("proj-48-");
    mkdirSync(join(projectDir, "docs"), { recursive: true });
    writeFileSync(
      join(projectDir, "package.json"),
      JSON.stringify({ name: "enriched-proj", version: "1.2.3" }, null, 2),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "nexo-palace.config.json"),
      JSON.stringify({ projectName: "enriched-proj", docs: ["docs"] }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, "docs", "spec.md"),
      "# Spec\n\n## RF-01: Estado activo\n\nDetalle.\n",
      "utf8",
    );

    initProject({ root: projectDir });
    const db = openDb();
    upsertNode(db, {
      id: "req:RF-01",
      type: "requirement",
      path: "docs/spec.md",
      name: "RF-01",
      status: "done",
    });
    upsertNode(db, {
      id: "req:RF-02",
      type: "requirement",
      path: "docs/spec.md",
      name: "RF-02",
      status: "NEEDS_REVIEW",
    });

    const server = await startServer({ root: projectDir, connectTransport: false });
    const client = new Client({ name: "test-48-client", version: "0.1.0" }, { capabilities: {} });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    await client.callTool({ name: "memory_map", arguments: { provider: "offline" } });

    for (let i = 1; i <= 4; i++) {
      await client.callTool({
        name: "memory_record_decision",
        arguments: {
          context: `Contexto ${i}`,
          decision: `Decisión compacta número ${i}`,
          tags: ["compact"],
        },
      });
    }

    const statusRes = await client.callTool({ name: "memory_status", arguments: {} });
    const status = JSON.parse(
      (statusRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}",
    ) as {
      version: string | null;
      git: unknown;
      requirementsByStatus: Record<string, number>;
      recentDecisions: Array<{ id: string; title: string; date: string | null }>;
    };

    expect(status.version).toBe("1.2.3");
    expect(status.git).toBeNull();
    expect(status.requirementsByStatus).toBeDefined();
    expect(status.recentDecisions).toHaveLength(3);
    expect(status.recentDecisions[0].title).toContain("4");

    const queryRes = await client.callTool({
      name: "memory_query",
      arguments: {
        query: "Decisión compacta",
        scope: "decision",
        sort: "recent",
        includeContent: false,
        limit: 2,
      },
    });
    const queryPayload = JSON.parse(
      (queryRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}",
    ) as {
      results: Array<{ nodeType: string; content?: string; title?: string }>;
    };
    expect(queryPayload.results).toHaveLength(2);
    expect(queryPayload.results[0].nodeType).toBe("decision");
    expect(queryPayload.results[0].title).toContain("4");
    expect(queryPayload.results[0].content).toBeUndefined();

    await client.close();
    await server.close();
  });
});
