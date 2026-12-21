import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { initProject, isSystemRoot, isUnsafeWorkspaceRoot, resetConfig } from "../../src/config.ts";
import { walkFiles, isMarkdown } from "../../src/util.ts";

describe("auto-discovery de docs y codeDirs", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "nexo-palace-config-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    resetConfig();
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("detecta subproyectos de primer nivel como viz-app/src cuando no hay src/ en raíz", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "viz-app", "src"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "pkg", "src"), { recursive: true });

    const cfg = initProject({ root: dir });
    expect(cfg.docs).toEqual(["."]);
    expect(cfg.codeDirs).toEqual(["viz-app/src"]);
  });

  it("detecta addons/ por defecto para proyectos tipo Odoo/Python", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "addons", "mi_modulo"), { recursive: true });
    writeFileSync(join(dir, "addons", "mi_modulo", "__init__.py"), "", "utf8");

    const cfg = initProject({ root: dir });
    expect(cfg.codeDirs).toContain("addons");
  });

  it("hace fallback a ['.'] en codeDirs si no hay carpetas estándar", () => {
    const dir = makeTempDir();
    writeFileSync(join(dir, "index.ts"), "export const x = 1;\n", "utf8");

    const cfg = initProject({ root: dir });
    expect(cfg.codeDirs).toEqual(["."]);
  });

  it("walkFiles soporta archivos individuales y evita duplicados", () => {
    const dir = makeTempDir();
    const md = join(dir, "README.md");
    writeFileSync(md, "# Hola\n", "utf8");

    const out: string[] = [];
    walkFiles(md, isMarkdown, out);
    walkFiles(dir, isMarkdown, out);
    expect(out).toEqual([md]);
  });

  it("resuelve la raíz del proyecto desde el cwd del plugin (.agents/plugins/nexo-palace) aunque no exista nexo-palace.config.json", () => {
    const dir = makeTempDir();
    const pluginDir = join(dir, ".agents", "plugins", "nexo-palace");
    mkdirSync(pluginDir, { recursive: true });
    mkdirSync(join(dir, ".nexo-palace"), { recursive: true });

    const prevCwd = process.cwd();
    process.chdir(pluginDir);
    try {
      const cfg = initProject();
      expect(cfg.root).toBe(realpathSync(dir));
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("detecta la raíz del sistema como insegura y evita escanear directorios del SO en detectCodeDirs", () => {
    const sysRoot = process.platform === "win32" ? "C:\\" : "/";
    expect(isSystemRoot(sysRoot)).toBe(true);
    expect(isUnsafeWorkspaceRoot(sysRoot)).toBe(true);

    const dir = makeTempDir();
    expect(isSystemRoot(dir)).toBe(false);
    expect(isUnsafeWorkspaceRoot(dir)).toBe(false);

    const cfg = initProject({ root: sysRoot });
    expect(cfg.codeDirs).toEqual([]);
  });

  it("detecta automáticamente reglas multi-harness como tasteDirs", () => {
    const dir = mkdtempSync(join(tmpdir(), "nxpl-taste-"));
    try {
      mkdirSync(join(dir, ".commandcode", "taste"), { recursive: true });
      mkdirSync(join(dir, ".cursor", "rules"), { recursive: true });
      mkdirSync(join(dir, ".github"), { recursive: true });

      writeFileSync(join(dir, ".commandcode", "taste", "style.md"), "# Taste", "utf8");
      writeFileSync(join(dir, ".cursor", "rules", "nexo.mdc"), "# Cursor", "utf8");
      writeFileSync(join(dir, "CLAUDE.md"), "# Claude", "utf8");
      writeFileSync(join(dir, "GEMINI.md"), "# Gemini", "utf8");
      writeFileSync(join(dir, ".cursorrules"), "# Cursorrules", "utf8");
      writeFileSync(join(dir, ".github", "copilot-instructions.md"), "# Copilot", "utf8");

      const cfg = initProject({ root: dir });
      expect(cfg.tasteDirs).toContain(".commandcode/taste");
      expect(cfg.tasteDirs).toContain(".cursor/rules");
      expect(cfg.tasteDirs).toContain("CLAUDE.md");
      expect(cfg.tasteDirs).toContain("GEMINI.md");
      expect(cfg.tasteDirs).toContain(".cursorrules");
      expect(cfg.tasteDirs).toContain(".github/copilot-instructions.md");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
